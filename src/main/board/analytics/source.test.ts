import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CalendarAgenda, CalendarEvent, ClaudeRunRecord } from '@shared/board'
import { BoardStore } from '../store'
import { analyticsFromStore } from './source'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const TODAY = '2026-11-26'
const YESTERDAY = '2026-11-25'
const rules = { actor: 'rules' as const, reason: 'A rule' }

let dir: string
let store: BoardStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-board-analytics-'))
  store = BoardStore.open(dir, () => NOON)
})

afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

function daily(start: number, title = 'Daily'): CalendarEvent {
  return {
    id: title,
    title,
    start,
    end: start + 30 * MINUTE,
    allDay: false,
    availability: 'busy',
    cancelled: false,
    myResponse: null,
    organizer: null,
    organizedByMe: false,
    attendees: 3,
    meetingLink: null,
    private: false
  }
}

function agenda(id: string, ts: number, day: string, events: CalendarEvent[]): void {
  const payload: CalendarAgenda = { day, from: 'eventkit', calendars: 1, events }
  store.appendEvents([{ id, source: 'calendar', kind: 'agenda', ts, payload, keys: [] }])
}

function run(at: number, costUsd: number): ClaudeRunRecord {
  return {
    at,
    kind: 'reasoner',
    model: 'sonnet',
    durationMs: 1000,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
    status: 'ok'
  }
}

describe('board analytics from the store', () => {
  it("reads spans, cards, each day's latest agenda and Claude runs", () => {
    const card = store.createCard({ title: 'Review: #1', label: 'code-review' }, rules)
    store.insertSpan({
      start: NOON - 60 * MINUTE,
      end: NOON - 30 * MINUTE,
      kind: 'me',
      label: 'x',
      cardId: card.id
    })
    store.insertSpan({ start: NOON - 30 * MINUTE, end: NOON, kind: 'me', label: 'x' })
    store.insertSpan({ start: NOON - DAY, end: NOON - DAY + 10 * MINUTE, kind: 'me', label: 'x' })
    // The first agenda of the day had the daily at another time; only the latest counts.
    agenda('a1', NOON - 3 * 60 * MINUTE, TODAY, [daily(NOON - 4 * 60 * MINUTE)])
    agenda('a2', NOON - 2 * 60 * MINUTE, TODAY, [daily(NOON - 20 * MINUTE)])
    agenda('a3', NOON - DAY, YESTERDAY, [daily(NOON - DAY, 'Old daily')])
    store.recordClaudeRun(run(NOON - DAY, 0.5))
    store.recordClaudeRun(run(NOON - MINUTE, 0.25))

    const result = analyticsFromStore(store, { from: YESTERDAY, to: TODAY }, NOON)

    expect(result.days[1].mine).toEqual([
      { key: 'code-review', ms: 30 * MINUTE },
      { key: 'meeting', ms: 20 * MINUTE },
      { key: 'no-card', ms: 10 * MINUTE }
    ])
    expect(result.days[0].mine).toEqual([{ key: 'meeting', ms: 10 * MINUTE }])
    expect(result.items[0]).toMatchObject({ cardId: card.id, title: 'Review: #1' })
    expect(result.days.map((day) => day.costUsd)).toEqual([0.5, 0.25])
    expect(result.costKeptFrom).toBe(YESTERDAY)
  })

  it('has no cost before the oldest run kept, and is empty with no store', () => {
    store.recordClaudeRun(run(NOON, 1))
    expect(
      analyticsFromStore(store, { from: YESTERDAY, to: TODAY }, NOON).days.map((d) => d.costUsd)
    ).toEqual([null, 1])

    const empty = analyticsFromStore(null, { from: YESTERDAY, to: TODAY }, NOON)
    expect(empty.days).toHaveLength(2)
    expect(empty.mine).toEqual([])
  })

  it('refuses a range longer than the year grid needs', () => {
    expect(() => analyticsFromStore(store, { from: '2024-01-01', to: TODAY }, NOON)).toThrow(
      /At most/
    )
  })
})
