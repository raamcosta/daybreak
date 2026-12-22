/** Board days are local calendar days, written `YYYY-MM-DD`. */

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** The local day a time falls on. */
export function boardDay(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Local midnight at the start of the day, and at the start of the next day. */
export function dayRange(day: string): { start: number; end: number } {
  if (!DAY_PATTERN.test(day)) throw new Error(`Not a day: ${day}`)
  const [year, month, date] = day.split('-').map(Number)
  return {
    start: new Date(year, month - 1, date).getTime(),
    end: new Date(year, month - 1, date + 1).getTime()
  }
}
