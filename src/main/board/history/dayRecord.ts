import type { BoardSnapshot, DayRecord } from '@shared/board'
import { buildSnapshot } from '../snapshot'
import type { BoardStore } from '../store'

/** The day's board as the store has it now. */
export function dayRecordOf(store: BoardStore, day: string, now: number): DayRecord {
  return recordFromSnapshot(
    buildSnapshot({
      store,
      day,
      now,
      health: { state: 'ok', message: null },
      activity: null,
      collectors: []
    })
  )
}

export function recordFromSnapshot(snapshot: BoardSnapshot): DayRecord {
  const { date, at, cards, topics, trail, spans, timeByCard, timeByApp, timeByLabel, links } =
    snapshot
  return { date, at, cards, topics, trail, spans, timeByCard, timeByApp, timeByLabel, links }
}
