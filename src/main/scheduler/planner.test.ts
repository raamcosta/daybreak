import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Weekday } from '@shared/model'
import { nextRunAt, planDueRuns, type PlannedRoutine } from './planner'

// London has DST (last Sunday of March and of October) and is not the UTC the CI may run in.
beforeAll(() => {
  vi.stubEnv('TZ', 'Europe/London')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

const weekdays: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
const everyDay: Weekday[] = [...weekdays, 'sat', 'sun']

/** Local time, e.g. "2026-11-05 08:00". */
function at(text: string): Date {
  const [date, time] = text.split(' ')
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  return new Date(y, m - 1, d, hh, mm)
}

interface Case {
  name: string
  days?: Weekday[]
  time?: string
  missedRuns?: 'each' | 'latest'
  paused?: boolean
  last?: string
  now: string
  due: string[]
}

function routine(c: Case): PlannedRoutine {
  return {
    id: 'journal',
    definition: {
      schedule: { days: c.days ?? weekdays, time: c.time ?? '08:00' },
      missedRuns: c.missedRuns ?? 'each',
      paused: c.paused ?? false
    }
  }
}

// 2026-11-05 is a Thursday. 2026-11-07/08 is a weekend.
const cases: Case[] = [
  // ---- brand-new routines ----
  { name: 'new: before the scheduled time', last: undefined, now: '2026-11-05 07:59', due: [] },
  { name: 'new: at the scheduled time', now: '2026-11-05 08:00', due: ['2026-11-05'] },
  { name: 'new: later the same day', now: '2026-11-05 17:30', due: ['2026-11-05'] },
  { name: 'new: on a day it is not scheduled', now: '2026-11-07 10:00', due: [] },
  { name: 'new: never a backlog, even with each', now: '2026-11-09 09:00', due: ['2026-11-09'] },
  {
    name: 'new: an old week record counts as new',
    last: '2026-W44',
    now: '2026-11-05 09:00',
    due: ['2026-11-05']
  },

  // ---- up to date ----
  { name: 'done today', last: '2026-11-05', now: '2026-11-05 23:00', due: [] },
  {
    name: 'done yesterday, before today’s time',
    last: '2026-11-04',
    now: '2026-11-05 07:00',
    due: []
  },
  {
    name: 'done yesterday, after today’s time',
    last: '2026-11-04',
    now: '2026-11-05 08:00',
    due: ['2026-11-05']
  },
  { name: 'record from the future', last: '2026-11-10', now: '2026-11-05 09:00', due: [] },

  // ---- missed days ----
  {
    name: 'each: several missed days, oldest first',
    last: '2026-11-02',
    now: '2026-11-05 09:00',
    due: ['2026-11-03', '2026-11-04', '2026-11-05']
  },
  {
    name: 'latest: several missed days give one run',
    missedRuns: 'latest',
    last: '2026-11-02',
    now: '2026-11-05 09:00',
    due: ['2026-11-05']
  },
  {
    name: 'each: missed days but today not yet due',
    last: '2026-11-02',
    now: '2026-11-05 07:00',
    due: ['2026-11-03', '2026-11-04']
  },
  {
    name: 'latest: today not yet due gives yesterday',
    missedRuns: 'latest',
    last: '2026-11-02',
    now: '2026-11-05 07:00',
    due: ['2026-11-04']
  },
  {
    name: 'each: capped at the newest 10',
    last: '2026-09-01',
    now: '2026-11-05 09:00',
    due: [
      '2026-10-23',
      '2026-10-26',
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05'
    ]
  },

  // ---- weekends ----
  {
    name: 'Monday after a weekend: weekends do not count',
    last: '2026-11-06',
    now: '2026-11-09 08:30',
    due: ['2026-11-09']
  },
  {
    name: 'Monday before its time after a weekend',
    last: '2026-11-06',
    now: '2026-11-09 07:30',
    due: []
  },
  {
    name: 'Monday after missing Friday',
    last: '2026-11-05',
    now: '2026-11-09 08:30',
    due: ['2026-11-06', '2026-11-09']
  },
  {
    name: 'Saturday after missing Friday',
    last: '2026-11-05',
    now: '2026-11-07 12:00',
    due: ['2026-11-06']
  },
  {
    name: 'every day: weekends count when scheduled',
    days: everyDay,
    last: '2026-11-06',
    now: '2026-11-09 08:30',
    due: ['2026-11-07', '2026-11-08', '2026-11-09']
  },

  // ---- paused ----
  { name: 'paused never runs', paused: true, last: '2026-11-02', now: '2026-11-05 09:00', due: [] },
  { name: 'paused new routine never runs', paused: true, now: '2026-11-05 09:00', due: [] },

  // ---- DST (Europe/London: 2026-03-29 springs forward, 2026-10-25 falls back) ----
  {
    name: 'DST spring: the short Sunday counts once',
    days: everyDay,
    last: '2026-03-27',
    now: '2026-03-30 07:00',
    due: ['2026-03-28', '2026-03-29']
  },
  {
    name: 'DST spring: a time that does not exist runs after the jump',
    days: everyDay,
    time: '01:30',
    last: '2026-03-28',
    now: '2026-03-29 02:45',
    due: ['2026-03-29']
  },
  {
    name: 'DST fall: just before the time on the day after',
    days: everyDay,
    last: '2026-10-25',
    now: '2026-10-26 07:59',
    due: []
  },
  {
    name: 'DST fall: the long Sunday counts once',
    days: everyDay,
    last: '2026-10-24',
    now: '2026-10-26 08:00',
    due: ['2026-10-25', '2026-10-26']
  },
  {
    name: 'DST fall: a time that happens twice is due after the first',
    days: everyDay,
    time: '01:30',
    last: '2026-10-24',
    now: '2026-10-25 01:45',
    due: ['2026-10-25']
  }
]

describe('planDueRuns', () => {
  it('runs in a time zone with DST', () => {
    expect(at('2026-03-29 01:30').getHours()).toBe(2)
  })

  it.each(cases)('$name', (c) => {
    const last: Record<string, string> = c.last === undefined ? {} : { journal: c.last }
    const due = planDueRuns([routine(c)], last, at(c.now))
    expect(due).toEqual(c.due.map((forDate) => ({ routineId: 'journal', forDate })))
  })

  it('starts one run for the newest day when a run covers every day since my last approval', () => {
    const journal = routine({ name: '', now: '', due: [] })
    journal.definition.covers = 'sinceApproved'
    expect(planDueRuns([journal], { journal: '2026-11-02' }, at('2026-11-05 09:00'))).toEqual([
      { routineId: 'journal', forDate: '2026-11-05' }
    ])
  })

  it('plans each routine on its own', () => {
    const daily = routine({ name: '', now: '', due: [] })
    const weekly: PlannedRoutine = {
      id: 'weekly-review',
      definition: { ...daily.definition, schedule: { days: ['fri'], time: '16:00' } }
    }
    const paused: PlannedRoutine = {
      id: 'paused',
      definition: { ...daily.definition, paused: true }
    }
    expect(
      planDueRuns(
        [daily, weekly, paused],
        { journal: '2026-11-04', 'weekly-review': '2026-10-30' },
        at('2026-11-06 17:00')
      )
    ).toEqual([
      { routineId: 'journal', forDate: '2026-11-05' },
      { routineId: 'journal', forDate: '2026-11-06' },
      { routineId: 'weekly-review', forDate: '2026-11-06' }
    ])
  })
})

describe('nextRunAt', () => {
  const schedule = { days: weekdays, time: '08:00' }

  it.each([
    ['2026-11-05 07:59', '2026-11-05 08:00'],
    ['2026-11-05 08:00', '2026-11-06 08:00'],
    ['2026-11-06 09:00', '2026-11-09 08:00'],
    ['2026-11-07 12:00', '2026-11-09 08:00']
  ])('from %s is %s', (now, next) => {
    expect(nextRunAt({ schedule, paused: false }, at(now))).toEqual(at(next))
  })

  it('has none while paused', () => {
    expect(nextRunAt({ schedule, paused: true }, at('2026-11-05 07:00'))).toBeUndefined()
  })
})

describe('monthly schedules', () => {
  interface MonthlyCase {
    name: string
    monthDays: number[]
    missedRuns?: 'each' | 'latest'
    paused?: boolean
    last?: string
    now: string
    due: string[]
  }

  function monthly(c: MonthlyCase): PlannedRoutine {
    return {
      id: 'journal',
      definition: {
        schedule: { monthDays: c.monthDays, time: '09:00' },
        missedRuns: c.missedRuns ?? 'each',
        paused: c.paused ?? false
      }
    }
  }

  const monthlyCases: MonthlyCase[] = [
    { name: 'new: on its day', monthDays: [5], now: '2026-11-05 09:00', due: ['2026-11-05'] },
    { name: 'new: before its time', monthDays: [5], now: '2026-11-05 08:59', due: [] },
    { name: 'new: on another day', monthDays: [5], now: '2026-11-06 09:00', due: [] },
    { name: 'new: never a backlog', monthDays: [1, 15], now: '2026-11-20 09:00', due: [] },
    {
      name: 'done this month',
      monthDays: [5],
      last: '2026-11-05',
      now: '2026-11-30 23:00',
      due: []
    },
    {
      name: 'each: one run per missed day, across a year end',
      monthDays: [1, 15],
      last: '2026-11-15',
      now: '2027-01-15 10:00',
      due: ['2026-12-01', '2026-12-15', '2027-01-01', '2027-01-15']
    },
    {
      name: 'latest: only the newest missed day',
      monthDays: [1, 15],
      missedRuns: 'latest',
      last: '2026-11-15',
      now: '2027-01-10 10:00',
      due: ['2027-01-01']
    },
    {
      name: 'the 31st runs on the last day of each shorter month',
      monthDays: [31],
      last: '2026-12-31',
      now: '2027-05-01 10:00',
      due: ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']
    },
    {
      name: 'the 29th runs on 29 February in a leap year',
      monthDays: [29],
      last: '2028-01-29',
      now: '2028-03-01 10:00',
      due: ['2028-02-29']
    },
    {
      name: 'the 29th runs on 28 February in other years',
      monthDays: [29],
      last: '2027-01-29',
      now: '2027-03-01 10:00',
      due: ['2027-02-28']
    },
    {
      name: 'two days that fall on the same last day run once',
      monthDays: [30, 31],
      last: '2027-01-31',
      now: '2027-03-02 10:00',
      due: ['2027-02-28']
    },
    {
      name: 'the 30th and 31st both run in a long month',
      monthDays: [30, 31],
      last: '2027-02-28',
      now: '2027-03-31 10:00',
      due: ['2027-03-30', '2027-03-31']
    },
    {
      name: 'each: a long gap keeps the newest 10 runs',
      monthDays: [5],
      last: '2025-01-05',
      now: '2026-11-05 10:00',
      due: [
        '2026-02-05',
        '2026-03-05',
        '2026-04-05',
        '2026-05-05',
        '2026-06-05',
        '2026-07-05',
        '2026-08-05',
        '2026-09-05',
        '2026-10-05',
        '2026-11-05'
      ]
    },
    {
      name: 'paused: nothing runs',
      monthDays: [5],
      paused: true,
      last: '2026-10-05',
      now: '2026-11-05 10:00',
      due: []
    }
  ]

  it.each(monthlyCases)('$name', (c) => {
    const last: Record<string, string> = c.last === undefined ? {} : { journal: c.last }
    const due = planDueRuns([monthly(c)], last, at(c.now))
    expect(due).toEqual(c.due.map((forDate) => ({ routineId: 'journal', forDate })))
  })

  it.each([
    [[5], '2026-11-05 08:00', '2026-11-05 09:00'],
    [[5], '2026-11-05 09:00', '2026-12-05 09:00'],
    [[1, 15], '2026-11-02 09:00', '2026-11-15 09:00'],
    [[1], '2027-01-01 09:30', '2027-02-01 09:00'],
    [[31], '2027-02-01 09:00', '2027-02-28 09:00'],
    [[30], '2028-02-01 09:00', '2028-02-29 09:00'],
    [[31], '2026-04-30 09:01', '2026-05-31 09:00']
  ])('%j from %s next runs %s', (monthDays, now, next) => {
    const schedule = { monthDays, time: '09:00' }
    expect(nextRunAt({ schedule, paused: false }, at(now))).toEqual(at(next))
  })

  it('has no next run while paused', () => {
    const schedule = { monthDays: [5], time: '09:00' }
    expect(nextRunAt({ schedule, paused: true }, at('2026-11-01 07:00'))).toBeUndefined()
  })
})
