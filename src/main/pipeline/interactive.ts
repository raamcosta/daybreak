import { watch as fsWatch } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import type { RunRef } from '@shared/pipeline'
import type { Herdr } from '../terminal'
import { refText } from './runStore'

const TAB_CLOSED = 'The tab closed before the step wrote its output'
/** herdr can miss one answer (e.g. while it restarts), so one miss is not enough. */
const MISSES_BEFORE_GONE = 2

export interface WatcherTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** Calls `onChange` when a file under `dir` may have changed. Returns a function that stops it. */
export type FileWatch = (dir: string, onChange: (file: string) => void) => () => void

/** What the watcher needs from the pipeline. */
export interface InteractiveSteps {
  readonly runsRoot: string
  listInteractive(): Promise<{ ref: RunRef; stepId: string; paneId: string }[]>
  /** Finishes the step when its files are there and valid; false when they are not yet. */
  completeInteractive(ref: RunRef, stepId: string): Promise<boolean>
  failInteractive(ref: RunRef, stepId: string, reason: string): Promise<void>
}

export interface InteractiveWatcherOptions {
  steps: InteractiveSteps
  terminal: Herdr
  timers: WatcherTimers
  intervalMs: number
  /** Unset: `fs.watch`. Checks still run every `intervalMs` without it. */
  watch?: FileWatch
}

/**
 * Follows interactive agent steps, which go on in herdr tabs the app does not
 * own. Everything it needs is in the run files, so it picks up steps started
 * before the app restarted.
 */
export class InteractiveWatcher {
  private readonly misses = new Map<string, number>()
  private chain: Promise<void> = Promise.resolve()
  /** A look for files that waits for its turn. It will see every file written until it starts. */
  private filesQueued: Promise<void> | null = null
  private timer: unknown
  private stopWatch?: () => void

  constructor(private readonly options: InteractiveWatcherOptions) {}

  async start(): Promise<void> {
    this.timer = this.options.timers.setInterval(() => void this.check(), this.options.intervalMs)
    const root = this.options.steps.runsRoot
    try {
      await mkdir(root, { recursive: true })
      if (this.timer === undefined) return
      this.stopWatch = (this.options.watch ?? nodeWatch)(root, (file) => {
        if (file.endsWith('.md') || file.endsWith('.json')) void this.check({ panes: false })
      })
    } catch (error) {
      console.error('Could not watch the run folders; checking on a timer only', error)
    }
    await this.check()
  }

  stop(): void {
    if (this.timer !== undefined) this.options.timers.clearInterval(this.timer)
    this.timer = undefined
    this.stopWatch?.()
    this.stopWatch = undefined
  }

  /**
   * Finishes every interactive step that wrote its files, or whose tab is
   * gone. `panes: false` only looks for files, so a burst of file events
   * can't count as two pane checks in a row.
   */
  check(options: { panes: boolean } = { panes: true }): Promise<void> {
    // Each check reads every run, so a burst of file events shares one.
    if (!options.panes && this.filesQueued) return this.filesQueued
    // One check at a time, so a step is never finished twice.
    this.chain = this.chain.then(() => {
      if (!options.panes) this.filesQueued = null
      return this.checkAll(options.panes).catch((error: unknown) =>
        console.error('Could not check interactive steps', error)
      )
    })
    if (!options.panes) this.filesQueued = this.chain
    return this.chain
  }

  private async checkAll(panes: boolean): Promise<void> {
    for (const { ref, stepId, paneId } of await this.options.steps.listInteractive()) {
      const key = `${refText(ref)}#${stepId}`
      try {
        if (await this.options.steps.completeInteractive(ref, stepId)) {
          this.misses.delete(key)
          continue
        }
        if (!panes) continue
        if (await this.options.terminal.paneExists(paneId)) {
          this.misses.delete(key)
          continue
        }
        const misses = (this.misses.get(key) ?? 0) + 1
        if (misses < MISSES_BEFORE_GONE) {
          this.misses.set(key, misses)
          continue
        }
        this.misses.delete(key)
        await this.options.steps.failInteractive(ref, stepId, TAB_CLOSED)
      } catch (error) {
        console.error(`Could not check the interactive step ${key}`, error)
      }
    }
  }
}

const nodeWatch: FileWatch = (dir, onChange) => {
  const watcher = fsWatch(dir, { recursive: true }, (_event, file) => {
    if (file) onChange(file.toString())
  })
  watcher.on('error', (error) => console.error('Watching the run folders failed', error))
  return () => watcher.close()
}
