const DAY_MS = 24 * 60 * 60 * 1000

/** Most days one run covers. Older days are not collected. */
export const MAX_COVERED_DAYS = 14

/** The retro period a day falls in: the day, its ISO week, or its month. */
export function retroPeriodKey(retro: 'daily' | 'weekly' | 'monthly', forDate: string): string {
  const day = parseDay(forDate)
  if (!day || retro === 'daily') return forDate
  return retro === 'weekly' ? weekKey(day) : forDate.slice(0, 7)
}

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "Tuesday 1 December 2026". */
export function describeDay(day: string): string {
  const date = parseDay(day)
  if (!date) return day
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'long' })
  const month = date.toLocaleDateString('en-GB', { month: 'long' })
  return `${weekday} ${date.getDate()} ${month} ${date.getFullYear()}`
}

export function addDays(day: string, days: number): string {
  const date = parseDay(day)
  if (!date) throw new Error(`Not a day: ${day}`)
  return dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days))
}

export function isWeekend(day: string): boolean {
  const weekday = parseDay(day)?.getDay()
  return weekday === 0 || weekday === 6
}

/** The day before `day`, or the last weekday before it. */
export function dayBefore(day: string, skipWeekends: boolean): string {
  let before = addDays(day, -1)
  while (skipWeekends && isWeekend(before)) before = addDays(before, -1)
  return before
}

export interface CoversOptions {
  covers: 'dayBefore' | 'sinceApproved'
  skipWeekends: boolean
  /** The run's day. */
  forDate: string
  /** The last day an approved run covered. Unset: none yet. */
  bookmark?: string
}

/**
 * The days a run covers, oldest first. Always at least one day, so a run
 * started right after an approval still collects something.
 */
export function coveredDays(options: CoversOptions): string[] {
  const { forDate, skipWeekends, bookmark } = options
  const last = dayBefore(forDate, skipWeekends)
  if (options.covers === 'dayBefore' || !bookmark || bookmark >= last) return [last]
  const days: string[] = []
  for (let day = last; day > bookmark && days.length < MAX_COVERED_DAYS;) {
    days.unshift(day)
    day = dayBefore(day, skipWeekends)
  }
  return days
}

function parseDay(day: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return match ? new Date(+match[1], +match[2] - 1, +match[3]) : undefined
}

function weekKey(date: Date): string {
  // ISO week: the week's Thursday decides the year.
  const thursday = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 3 - ((date.getDay() + 6) % 7)
  )
  const jan1 = new Date(thursday.getFullYear(), 0, 1)
  const week = 1 + Math.floor(Math.round((thursday.getTime() - jan1.getTime()) / DAY_MS) / 7)
  return `${thursday.getFullYear()}-W${pad(week)}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
