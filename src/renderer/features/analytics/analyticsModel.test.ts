import { describe, expect, it } from 'vitest'
import type { AnalyticsDay } from '@shared/board'
import {
  activityLevel,
  byKeyOrder,
  daySummary,
  hourScale,
  mainLabel,
  mondayOf,
  rangeFor,
  yearRange
} from './analyticsModel'

const HOUR = 60 * 60_000

function day(fields: Partial<AnalyticsDay>): AnalyticsDay {
  return {
    day: '2026-11-26',
    start: null,
    mine: [],
    agents: [],
    mineByTopic: [],
    agentsByTopic: [],
    activeMs: 0,
    awayMs: 0,
    costUsd: null,
    ...fields
  }
}

describe('analytics ranges', () => {
  it('finds the Monday of a week, across a month end', () => {
    expect(mondayOf('2026-11-26')).toBe('2026-11-23')
    expect(mondayOf('2026-11-23')).toBe('2026-11-23')
    expect(mondayOf('2026-11-29')).toBe('2026-11-23')
    expect(mondayOf('2026-12-02')).toBe('2026-11-30')
  })

  it('gives the week or month that holds today, or one before', () => {
    expect(rangeFor('week', 0, '2026-11-26')).toEqual({
      from: '2026-11-23',
      to: '2026-11-29',
      name: '23 – 29 Nov 2026'
    })
    expect(rangeFor('week', -1, '2026-12-02')).toEqual({
      from: '2026-11-23',
      to: '2026-11-29',
      name: '23 – 29 Nov 2026'
    })
    expect(rangeFor('week', 0, '2026-12-02').name).toBe('30 Nov – 6 Dec 2026')
    expect(rangeFor('month', 0, '2026-11-26')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      name: 'November 2026'
    })
    expect(rangeFor('month', -11, '2026-11-26')).toMatchObject({
      from: '2025-12-01',
      to: '2025-12-31'
    })
  })

  it('makes the year grid 53 whole weeks starting on a Monday', () => {
    expect(yearRange('2026-11-26')).toEqual({ from: '2025-11-24', to: '2026-11-26' })
  })
})

describe('analytics helpers', () => {
  it('keeps every stack in the same order, grey buckets last', () => {
    expect(
      byKeyOrder([
        { key: 'no-card', ms: 5 },
        { key: 'tooling', ms: 1 },
        { key: 'development', ms: 2 },
        { key: 'unlabelled', ms: 3 }
      ]).map((time) => time.key)
    ).toEqual(['development', 'tooling', 'unlabelled', 'no-card'])
  })

  it("names a day's main label, skipping time on no card", () => {
    const busy = day({
      mine: [
        { key: 'no-card', ms: 3 * HOUR },
        { key: 'tooling', ms: 2 * HOUR + 15 * 60_000 }
      ],
      activeMs: 5 * HOUR + 15 * 60_000
    })
    expect(mainLabel(busy)).toBe('tooling')
    expect(daySummary(busy)).toBe('Thu 26 Nov: 5h 15m, main label Tooling')
    expect(daySummary(day({ mine: [{ key: 'no-card', ms: HOUR }], activeMs: HOUR }))).toBe(
      'Thu 26 Nov: 1h 00m, not on a card'
    )
    expect(daySummary(day({}))).toBe('Thu 26 Nov: nothing tracked')
  })

  it('picks a scale in whole hours, and a shade per day', () => {
    expect(hourScale(0)).toEqual({ top: HOUR, step: HOUR })
    expect(hourScale(3.2 * HOUR)).toEqual({ top: 4 * HOUR, step: HOUR })
    expect(hourScale(7.5 * HOUR)).toEqual({ top: 8 * HOUR, step: 2 * HOUR })
    expect(hourScale(13 * HOUR)).toEqual({ top: 16 * HOUR, step: 4 * HOUR })
    expect([0, HOUR, 3 * HOUR, 5 * HOUR, 9 * HOUR].map(activityLevel)).toEqual([0, 1, 2, 3, 4])
  })
})
