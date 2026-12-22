import { z } from 'zod'
import { CalendarEvent } from '@shared/board'

/** The helper's flag for reading calendars instead of apps and windows. */
export const CALENDAR_FLAG = '--calendar'

export const CalendarAccess = z.enum([
  'granted',
  'not-determined',
  'denied',
  'restricted',
  'write-only'
])
export type CalendarAccess = z.infer<typeof CalendarAccess>

/**
 * The lines the Swift helper prints with `--calendar`, one JSON object per
 * line. Events come without bodies, notes or links: only whether there is an
 * online meeting link, and of which kind.
 */
export const CalendarLine = z.discriminatedUnion('type', [
  /** On start, and when the calendar permission changes. */
  z.object({ type: z.literal('calendar-access'), access: CalendarAccess }),
  /** Today's events, on start, when the calendars change, and every few minutes. */
  z.object({
    type: z.literal('agenda'),
    day: z.string(),
    calendars: z.number().int(),
    events: z.array(CalendarEvent.omit({ private: true }))
  })
])
export type CalendarLine = z.infer<typeof CalendarLine>

/** null for a line that is not valid JSON or not a known shape. */
export function parseCalendarLine(line: string): CalendarLine | null {
  const text = line.trim()
  if (!text) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = CalendarLine.safeParse(json)
  return parsed.success ? parsed.data : null
}
