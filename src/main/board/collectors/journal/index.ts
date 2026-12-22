import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { boardDay, type CollectorStatus, type JournalGoals } from '@shared/board'
import type { Collector, CollectorContext } from '../../types'
import type { CollectorFactory } from '../index'
import { dailyNotePath, readGoals } from './goals'

export { dailyNotePath, parseGoals, readGoals } from './goals'

/** Note apps and iCloud write a note in a few steps; read once they settle. */
export const JOURNAL_SETTLE_MS = 300
/** A safety check, in case a file event is missed (iCloud can be odd). */
export const JOURNAL_CHECK_MS = 5 * 60_000

export interface JournalCollectorOptions {
  settleMs?: number
  checkMs?: number
}

type Watching = 'month' | 'journal' | 'nothing'

/**
 * Reads today's goals from my daily note
 * (`<journalFolder>/<Month>/<DD-MM-YY>.md`) and sends `journal/goals` on start
 * and whenever they change. Empty goals and repeats are not sent. It only
 * reads the vault, never writes it.
 *
 * It watches the month folder (the day's note may not exist yet), or the
 * journal folder until the month folder appears, and moves to the new day at
 * midnight.
 */
export class JournalCollector implements Collector {
  readonly id = 'journal'
  readonly label = 'Journal goals'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private watcher: FSWatcher | null = null
  private watching: Watching = 'nothing'
  private folder = ''
  private day = ''
  private filePath = ''
  private goalCount: number | null = null
  private lastSent: string | null = null
  private lastEventAt: number | null = null
  private settleTimer: unknown
  private midnightTimer: unknown
  private checkTimer: unknown
  private offSettings: (() => void) | null = null

  constructor(private readonly options: JournalCollectorOptions = {}) {}

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.offSettings = ctx.onSettingsChange((settings) => {
      if (settings.journalFolder !== this.folder) this.arm()
    })
    this.checkTimer = ctx.clock.setInterval(
      () => this.refresh(),
      this.options.checkMs ?? JOURNAL_CHECK_MS
    )
    this.arm()
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    this.offSettings?.()
    this.offSettings = null
    this.closeWatcher()
    if (ctx) {
      ctx.clock.clearTimeout(this.settleTimer)
      ctx.clock.clearTimeout(this.midnightTimer)
      ctx.clock.clearInterval(this.checkTimer)
    }
  }

  status(): CollectorStatus {
    const base = {
      id: this.id,
      label: this.label,
      mode: this.mode,
      lastEventAt: this.lastEventAt,
      lastPollAt: null
    }
    if (!this.ctx) return { ...base, state: 'off', message: null }
    if (!this.folder) {
      return { ...base, state: 'needs-setup', message: 'Set a journal folder in Board settings' }
    }
    if (this.watching === 'nothing') {
      return { ...base, state: 'needs-setup', message: `Journal folder not found: ${this.folder}` }
    }
    const message =
      this.goalCount === null || this.goalCount === 0
        ? `No goals yet in ${basename(this.filePath)}`
        : `${this.goalCount} goal${this.goalCount === 1 ? '' : 's'} today`
    return { ...base, state: 'live', message }
  }

  /** Points the watcher at today's month folder (or the journal folder) and reads the note. */
  private arm(): void {
    const ctx = this.ctx
    if (!ctx) return
    this.closeWatcher()
    const now = ctx.clock.now()
    this.folder = ctx.settings().journalFolder
    if (!this.folder) {
      this.watching = 'nothing'
      this.filePath = ''
      this.goalCount = null
      ctx.statusChanged()
      return
    }
    this.day = boardDay(now)
    const { monthFolder, filePath } = dailyNotePath(this.folder, new Date(now))
    if (this.filePath !== filePath) this.goalCount = null
    this.filePath = filePath
    const noteName = basename(filePath)
    if (existsSync(monthFolder)) {
      this.watching = 'month'
      this.watcher = this.watch(monthFolder, (name) => {
        if (name === null || name === noteName) this.scheduleRead()
      })
    } else if (existsSync(this.folder)) {
      this.watching = 'journal'
      this.watcher = this.watch(this.folder, () => {
        if (existsSync(monthFolder)) this.arm()
      })
    } else {
      this.watching = 'nothing'
    }
    this.armMidnight(now)
    ctx.statusChanged()
    void this.read()
  }

  private watch(folder: string, onChange: (name: string | null) => void): FSWatcher | null {
    try {
      const watcher = watch(folder, (_event, name) => onChange(name))
      // The folder went away (or iCloud evicted it): look again.
      watcher.on('error', () => this.arm())
      return watcher
    } catch (error) {
      this.ctx?.log.warn(`Could not watch ${folder}`, error)
      return null
    }
  }

  private closeWatcher(): void {
    try {
      this.watcher?.close()
    } catch {
      // Already closed.
    }
    this.watcher = null
  }

  private armMidnight(now: number): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(this.midnightTimer)
    const date = new Date(now)
    const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
    // A second late, so the clock is surely on the new day.
    this.midnightTimer = ctx.clock.setTimeout(() => this.arm(), midnight - now + 1000)
  }

  /** The safety check: catch a missed day change, a new month folder, or a missed write. */
  private refresh(): void {
    const ctx = this.ctx
    if (!ctx || !this.folder) return
    const { monthFolder } = dailyNotePath(this.folder, new Date(ctx.clock.now()))
    const dayChanged = boardDay(ctx.clock.now()) !== this.day
    if (dayChanged || this.watching !== 'month' || !existsSync(monthFolder)) this.arm()
    else void this.read()
  }

  private scheduleRead(): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(this.settleTimer)
    this.settleTimer = ctx.clock.setTimeout(
      () => void this.read(),
      this.options.settleMs ?? JOURNAL_SETTLE_MS
    )
  }

  private async read(): Promise<void> {
    const ctx = this.ctx
    if (!ctx || !this.filePath) return
    const { day, filePath } = this
    let text: string | null = null
    try {
      text = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        ctx.log.warn(`Could not read ${filePath}`, error)
      }
    }
    if (this.ctx !== ctx || this.filePath !== filePath) return
    const { goals, points } = readGoals(text ?? '')
    if (this.goalCount !== goals.length) {
      this.goalCount = goals.length
      ctx.statusChanged()
    }
    // A note that can't be read says nothing; one with no goals says I removed them all.
    if (text === null) return
    const fingerprint = JSON.stringify([day, goals, points])
    if (fingerprint === this.lastSent) return
    this.lastSent = fingerprint
    const payload: JournalGoals = { date: day, filePath, goals, points }
    const now = ctx.clock.now()
    this.lastEventAt = now
    ctx.emit({
      // One id per send: the same goals sent again later (after a change back) are a new event.
      id: `journal:${day}:${now}:${createHash('sha1').update(fingerprint).digest('hex').slice(0, 16)}`,
      source: 'journal',
      kind: 'goals',
      payload,
      keys: []
    })
    ctx.statusChanged()
  }
}

export const journalCollector: CollectorFactory = () => new JournalCollector()
