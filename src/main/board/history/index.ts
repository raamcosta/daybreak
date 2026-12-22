import { readFile } from 'node:fs/promises'
import {
  DayRecord,
  boardDay,
  type BoardSettings,
  type PastDay,
  type PastDayMode
} from '@shared/board'
import { dayExportPath, type BoardStore } from '../store'
import type { Logger } from '../types'
import { Replayer, type ReplayResult } from './replay'

export { DecisionPlayer, type DecisionTarget } from './apply'
export { dayRecordOf } from './dayRecord'
export { Replayer, type ReplayResult } from './replay'
export { applyYours } from './yours'

export interface PastDayRequestFull {
  date: string
  mode: PastDayMode
  /** Only for `replay`: the board at this time of the day instead of at its end. */
  at?: number
}

export interface HistoryDeps {
  /** The real store, or null while the Board is not running. */
  store(): BoardStore | null
  settings(): BoardSettings
  now(): number
  log: Logger
  pause?(): Promise<void>
}

/** Past days, replayed with today's rules or as they were saved. */
export class BoardHistory {
  private replayer: Replayer | null = null
  private replayerFor: BoardStore | null = null

  constructor(private readonly deps: HistoryDeps) {}

  async pastDay(request: PastDayRequestFull): Promise<PastDay> {
    const { date, mode } = request
    const store = this.deps.store()
    const empty = (message: string): PastDay => ({
      date,
      mode,
      record: null,
      skipped: [],
      canReplay: false,
      hasSaved: false,
      message
    })
    if (!store) return empty('The Board is not running')
    const replayer = this.replayerOf(store)
    const first = replayer.firstDay()
    const today = boardDay(this.deps.now())
    const canReplay = first !== null && date >= first && date < today
    const saved = store.dayRecord(date) ?? (await readDayFile(store.dataDir, date))
    const base = { date, mode, canReplay, hasSaved: saved !== null }
    if (mode === 'saved') {
      return {
        ...base,
        record: saved,
        skipped: [],
        message: saved ? null : 'Nothing was saved that day'
      }
    }
    if (!canReplay) {
      return {
        ...base,
        record: null,
        skipped: [],
        message:
          date >= today
            ? 'Today is the live board'
            : "This day's events are no longer kept, so it can't be replayed"
      }
    }
    let result: ReplayResult | null
    try {
      result = await replayer.replay(date, request.at)
    } catch (error) {
      this.deps.log.error(`Could not replay ${date}`, error)
      return { ...base, record: null, skipped: [], message: 'The replay failed' }
    }
    return {
      ...base,
      record: result?.record ?? null,
      skipped: result?.skipped ?? [],
      message: result ? null : 'Nothing to replay that day'
    }
  }

  /** Forgets replayed days, e.g. after the decision log was filled in. */
  forget(): void {
    this.replayer?.forget()
  }

  stop(): void {
    this.forget()
    this.replayer = null
    this.replayerFor = null
  }

  private replayerOf(store: BoardStore): Replayer {
    if (this.replayer && this.replayerFor === store) return this.replayer
    this.replayer?.forget()
    this.replayerFor = store
    this.replayer = new Replayer({
      source: store,
      settings: () => this.deps.settings(),
      log: this.deps.log,
      pause: this.deps.pause
    })
    return this.replayer
  }
}

/** The day file written before boards were saved in the database, read as a saved board. */
async function readDayFile(dataDir: string, day: string): Promise<DayRecord | null> {
  if (!dataDir) return null
  try {
    const content = JSON.parse(await readFile(dayExportPath(dataDir, day), 'utf8')) as Record<
      string,
      unknown
    >
    const parsed = DayRecord.safeParse({ ...content, at: content.at ?? content.exportedAt })
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
