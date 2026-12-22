import { describe, expect, it } from 'vitest'
import { coveredDays, dayBefore, describeDay } from './periods'

// 2026-11-30 is a Monday; 2026-11-28/29 is a weekend.
describe('dayBefore', () => {
  it('is the day before, or the Friday before a Monday when weekends are skipped', () => {
    expect(dayBefore('2026-12-02', false)).toBe('2026-12-01')
    expect(dayBefore('2026-11-30', false)).toBe('2026-11-29')
    expect(dayBefore('2026-11-30', true)).toBe('2026-11-27')
    expect(dayBefore('2026-11-29', true)).toBe('2026-11-27')
    expect(dayBefore('2026-12-01', true)).toBe('2026-11-30')
    expect(dayBefore('2027-01-01', false)).toBe('2026-12-31')
  })
})

describe('coveredDays', () => {
  const since = { covers: 'sinceApproved' as const, skipWeekends: true }

  it('covers the day before with dayBefore, whatever the bookmark', () => {
    expect(
      coveredDays({
        covers: 'dayBefore',
        skipWeekends: true,
        forDate: '2026-11-30',
        bookmark: '2026-11-20'
      })
    ).toEqual(['2026-11-27'])
  })

  it('covers every day after the bookmark up to yesterday', () => {
    // Off on Tue 1, back Wed 2: Monday's run was approved on Mon 30, covering Fri 27.
    expect(coveredDays({ ...since, forDate: '2026-12-02', bookmark: '2026-11-27' })).toEqual([
      '2026-11-30',
      '2026-12-01'
    ])
    expect(
      coveredDays({ ...since, skipWeekends: false, forDate: '2026-12-01', bookmark: '2026-11-27' })
    ).toEqual(['2026-11-28', '2026-11-29', '2026-11-30'])
  })

  it('covers the day before with no bookmark, or one that is already yesterday', () => {
    expect(coveredDays({ ...since, forDate: '2026-12-02' })).toEqual(['2026-12-01'])
    expect(coveredDays({ ...since, forDate: '2026-12-02', bookmark: '2026-12-01' })).toEqual([
      '2026-12-01'
    ])
  })

  it('covers at most 14 days, the newest ones', () => {
    const days = coveredDays({
      ...since,
      skipWeekends: false,
      forDate: '2026-12-31',
      bookmark: '2026-11-01'
    })
    expect(days).toHaveLength(14)
    expect(days[0]).toBe('2026-12-17')
    expect(days.at(-1)).toBe('2026-12-30')
  })
})

describe('describeDay', () => {
  it('names the weekday, day, month and year', () => {
    expect(describeDay('2026-12-01')).toBe('Tuesday 1 December 2026')
  })
})
