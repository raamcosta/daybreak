import { boardDay } from '@shared/board'

const pad = (n: number): string => String(n).padStart(2, '0')

/** `HH:mm`, local time. */
export function clockTime(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `YYYY-MM-DD HH:mm`, local time: what JQL and the prompts use. */
export function localMinute(ms: number): string {
  return `${boardDay(ms)} ${clockTime(ms)}`
}
