import { isMonthly, type Schedule, type Weekday } from '@shared/model'
import type { RoutineDefinition } from '@shared/pipeline'

/**
 * Decides which routine runs are due. Pure: all times are read in the local time zone.
 *
 * A run is for the day of its scheduled time. A routine scheduled Thursday 08:00
 * runs for Thursday ("2026-11-05"); if it needs yesterday's data, its prompts ask for it.
 * A monthly routine on the 31st runs on the last day of a shorter month, and for that day.
 */

export interface DueRun {
  routineId: string
  /** The day the run is for. */
  forDate: string
}

export interface PlannedRoutine {
  id: string
  definition: Pick<RoutineDefinition, 'schedule' | 'missedRuns' | 'paused'> &
    Partial<Pick<RoutineDefinition, 'covers'>>
}

/** Most runs one routine gets in a single catch-up with `missedRuns: each`. */
export const MAX_CATCH_UP_RUNS = 10

// Long enough to find MAX_CATCH_UP_RUNS days for a routine that runs once a week, or once a month.
const LOOKBACK_DAYS = { weekly: MAX_CATCH_UP_RUNS * 7 + 7, monthly: MAX_CATCH_UP_RUNS * 31 + 31 }

// A monthly routine's next day is at most a month away (the 1st, just after its time).
const LOOKAHEAD_DAYS = 31

const WEEKDAYS: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export function planDueRuns(
  routines: PlannedRoutine[],
  lastCompleted: Record<string, string>,
  now: Date
): DueRun[] {
  return routines.flatMap((routine) =>
    dueForRoutine(routine, lastCompleted[routine.id], now).map((forDate) => ({
      routineId: routine.id,
      forDate
    }))
  )
}

function dueForRoutine(routine: PlannedRoutine, last: string | undefined, now: Date): string[] {
  const { schedule, paused } = routine.definition
  // Its newest run covers every day since my last approval, so older days need no run of their own.
  const missedRuns =
    routine.definition.covers === 'sinceApproved' ? 'latest' : routine.definition.missedRuns
  if (paused) return []
  const due = dueDays(schedule, now)
  if (due.length === 0) return []
  const newest = due[due.length - 1]

  // A new routine (or one last run before days were the key) only runs for today.
  if (last === undefined || !DAY.test(last)) return newest === dayKey(now) ? [newest] : []
  const missed = due.filter((day) => day > last)
  if (missed.length === 0) return []
  return missedRuns === 'each' ? missed.slice(-MAX_CATCH_UP_RUNS) : [newest]
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Days whose scheduled time has passed, oldest first, within the lookback window. */
function dueDays(schedule: Schedule, now: Date): string[] {
  const [hours, minutes] = schedule.time.split(':').map(Number)
  const lookback = LOOKBACK_DAYS[isMonthly(schedule) ? 'monthly' : 'weekly']
  const days: string[] = []
  for (let back = lookback; back >= 0; back--) {
    // Built from calendar fields, not by subtracting 24h, so DST days stay whole days.
    const runAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hours, minutes)
    if (!runsOn(schedule, runAt)) continue
    if (runAt.getTime() > now.getTime()) continue
    days.push(dayKey(runAt))
  }
  return days
}

/** The next scheduled time after `now`, or undefined when the routine is paused. */
export function nextRunAt(
  definition: Pick<RoutineDefinition, 'schedule' | 'paused'>,
  now: Date
): Date | undefined {
  if (definition.paused) return undefined
  const [hours, minutes] = definition.schedule.time.split(':').map(Number)
  for (let ahead = 0; ahead <= LOOKAHEAD_DAYS; ahead++) {
    const runAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, hours, minutes)
    if (runAt.getTime() <= now.getTime()) continue
    if (runsOn(definition.schedule, runAt)) return runAt
  }
  return undefined
}

/**
 * Whether the schedule has a run on this calendar day. A listed day the month
 * doesn't have falls on its last day, so "the 30th and 31st" runs once on 28 February.
 */
export function runsOn(schedule: Schedule, date: Date): boolean {
  if (!isMonthly(schedule)) return schedule.days.includes(WEEKDAYS[date.getDay()])
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  return schedule.monthDays.some((day) => Math.min(day, lastDay) === date.getDate())
}

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
