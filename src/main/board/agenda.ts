import {
  CalendarAgenda,
  boardDay,
  linkKey,
  type BoardEvent,
  type CalendarEvent,
  type PowerMeeting
} from '@shared/board'

/** A calendar meeting going on, as the activity tracker holds it. */
export interface AgendaMeeting extends PowerMeeting {
  start: number
  end: number
}

/**
 * Would I plausibly be in it? All-day events, cancelled or declined ones, and
 * ones that leave my time free are not meetings I sit in. So is an invite I
 * answered tentatively. One I haven't answered still counts, though Exchange
 * shows it as tentative: many invites (a daily) never get an answer.
 */
export function countsAsMeeting(event: CalendarEvent): boolean {
  return (
    !event.allDay &&
    !event.cancelled &&
    !CANCELLED_TITLE.test(event.title) &&
    event.end > event.start &&
    event.myResponse !== 'declined' &&
    event.myResponse !== 'tentative' &&
    event.availability !== 'free'
  )
}

/** Exchange keeps a cancelled meeting on my calendar until I remove it, only renamed. */
const CANCELLED_TITLE = /^\s*cancell?ed\s*:/i

/** The meeting key of an event: its title and the day it starts. Null for a private one. */
export function meetingKeyOf(event: CalendarEvent): string | null {
  return event.private || !event.title.trim()
    ? null
    : linkKey.meeting(event.title, boardDay(event.start))
}

/** The keys of an agenda event: one per event that counts as a meeting. */
export function agendaKeys(agenda: CalendarAgenda): string[] {
  const keys = agenda.events
    .filter(countsAsMeeting)
    .map(meetingKeyOf)
    .filter((key): key is string => key !== null)
  return [...new Set(keys)]
}

/**
 * Today's events, from the latest agenda of each calendar source. Code only:
 * it never writes anything.
 */
export class Agenda {
  private readonly bySource = new Map<string, CalendarEvent[]>()

  /** Takes in an event. Returns true when it was an agenda. */
  apply(event: BoardEvent): boolean {
    if (event.source !== 'calendar' || event.kind !== 'agenda') return false
    const parsed = CalendarAgenda.safeParse(event.payload)
    if (!parsed.success) return false
    this.bySource.set(parsed.data.from, parsed.data.events)
    return true
  }

  events(): CalendarEvent[] {
    return [...this.bySource.values()].flat().sort((a, b) => a.start - b.start)
  }

  /** When the first meeting with one of these keys starts, or null when none has them. */
  startOf(keys: readonly string[]): number | null {
    const starts = this.events()
      .filter((event) => countsAsMeeting(event) && keys.includes(meetingKeyOf(event) ?? ''))
      .map((event) => event.start)
    return starts.length > 0 ? Math.min(...starts) : null
  }

  /** The meeting going on at `at`; when two overlap, the one that started last. */
  meetingAt(at: number): AgendaMeeting | null {
    const now = this.events()
      .filter((event) => countsAsMeeting(event) && event.start <= at && at < event.end)
      .sort((a, b) => b.start - a.start)[0]
    if (!now) return null
    const key = meetingKeyOf(now)
    return { title: key ? now.title : null, key, start: now.start, end: now.end }
  }
}
