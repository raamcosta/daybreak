import { dayRange } from './days'
import type { Span } from './model'

/** No working day starts before this hour, so the Mac waking at night does not start it. */
export const DAY_STARTS_AT_HOUR = 7

/**
 * How long I must be at the Mac with no break before the day counts as
 * started. A lone input (a nudge of the mouse, a Touch ID prompt) gives a
 * moment of activity before I go away again; that is still the night.
 */
export const WORK_START_STREAK_MS = 3 * 60_000

/**
 * When my working day began: the start of my first stretch at the Mac from
 * 07:00 on that lasts `WORK_START_STREAK_MS` with no away or pause in it, or
 * is still going. Agents don't count. null: not yet.
 */
export function workStart(spans: Span[], day: string, now: number): number | null {
  const earliest = dayRange(day).start + DAY_STARTS_AT_HOUR * 60 * 60_000
  let run: { start: number; end: number; open: boolean } | null = null
  const counts = (): boolean => !!run && (run.open || run.end - run.start >= WORK_START_STREAK_MS)
  const sorted = spans.filter((span) => span.kind !== 'agent').sort((a, b) => a.start - b.start)
  for (const span of sorted) {
    const end = span.end ?? now
    if (span.end !== null && span.end < earliest) continue
    if (span.kind === 'away' || span.kind === 'paused') {
      if (counts()) return run?.start ?? null
      run = null
      continue
    }
    const from = Math.max(span.start, earliest)
    run = run
      ? { start: run.start, end: Math.max(run.end, end), open: run.open || span.end === null }
      : { start: from, end, open: span.end === null }
  }
  return counts() ? (run?.start ?? null) : null
}
