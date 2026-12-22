import {
  boardDay,
  workStart,
  DAY_STARTS_AT_HOUR,
  dayRange,
  isWorkContext,
  type AnalyticsDay,
  type AnalyticsItem,
  type AnalyticsKey,
  type AnalyticsTime,
  type AnalyticsTopic,
  type BoardAnalytics,
  type CalendarEvent,
  type CardLabel,
  type Span,
  type TopicTime
} from '@shared/board'
import { countsAsMeeting } from '../agenda'

/** No working day starts before this hour, as on the Board: the Mac waking at night is not work. */
const HOUR = 60 * 60_000

/** What the aggregation needs to know about a card. */
export interface AnalyticsCard {
  id: string
  title: string
  label: CardLabel | null
  topicId: string | null
}

export interface AnalyticsRun {
  at: number
  costUsd: number | null
}

/**
 * Everything the numbers come from, as plain lists, so a day rebuilt from
 * somewhere other than the live database can be fed in the same way.
 */
export interface AnalyticsInput {
  from: string
  to: string
  now: number
  /** Spans that overlap the range: mine, agents', away and the rest. */
  spans: Span[]
  /** The cards those spans point at. A span whose card is missing counts as on no card. */
  cards: AnalyticsCard[]
  /** The topics those cards are in. A card whose topic is missing counts as in no topic. */
  topics: AnalyticsTopic[]
  /** Calendar events in the range. Repeats (from several agendas) are fine. */
  calendar: CalendarEvent[]
  runs: AnalyticsRun[]
  /** Days before this have no cost: their runs are no longer kept. */
  costKeptFrom: string
  /** Bundle ids whose time on no card is work. */
  workApps: readonly string[]
}

const PRIVATE_TITLE = 'Private'
const PRIVATE_MEETING_TITLE = 'Private meeting'
const UNKNOWN_APP = 'Other'

interface Meeting {
  start: number
  end: number
  title: string
}

/**
 * Time per card label for each day of a range, and over the whole range.
 *
 * Each day runs from 07:00 to midnight, or to `now`: time before 07:00 is the
 * night. Away time counts from my first moment at the Mac from then on.
 * My time on no card during a calendar meeting counts as Meeting, since I
 * was most likely in it; time on a card keeps the card's label.
 */
export function buildAnalytics(input: AnalyticsInput): BoardAnalytics {
  const cards = new Map(input.cards.map((card) => [card.id, card]))
  const meetings = meetingsOf(input.calendar)
  const items = new Map<string, AnalyticsItem>()
  const totalMine = new Map<AnalyticsKey, number>()
  const totalAgents = new Map<AnalyticsKey, number>()
  const topics = new Map(input.topics.map((topic) => [topic.id, topic]))
  const totalMineTopics = new Map<string | null, number>()
  const totalAgentTopics = new Map<string | null, number>()
  const topicOf = (card: AnalyticsCard | undefined): string | null =>
    card?.topicId && topics.has(card.topicId) ? card.topicId : null

  const addItem = (
    key: AnalyticsKey,
    cardId: string | null,
    title: string,
    ms: number,
    agent: boolean
  ): void => {
    const id = `${key}\n${cardId ?? `~${title}`}`
    const topicId = cardId ? topicOf(cards.get(cardId)) : null
    const item = items.get(id) ?? { key, cardId, topicId, title, ms: 0, agentMs: 0 }
    if (agent) item.agentMs += ms
    else item.ms += ms
    items.set(id, item)
  }

  const byDay = spansByDay(input.spans, input.from, input.to, input.now)
  const days = eachDay(input.from, input.to).map((day): AnalyticsDay => {
    const range = dayRange(day)
    const open = range.start + DAY_STARTS_AT_HOUR * HOUR
    const close = Math.min(range.end, input.now)
    const mine = new Map<AnalyticsKey, number>()
    const agents = new Map<AnalyticsKey, number>()
    const mineTopics = new Map<string | null, number>()
    const agentTopics = new Map<string | null, number>()
    const add = <K>(into: Map<K, number>, key: K, ms: number): void => {
      into.set(key, (into.get(key) ?? 0) + ms)
    }

    const clipped = (byDay.get(day) ?? [])
      .map((span) => ({
        span,
        from: Math.max(span.start, open),
        to: Math.min(span.end ?? input.now, close)
      }))
      .filter((part) => part.to > part.from)

    const start = workStart(byDay.get(day) ?? [], day, close)

    let awayMs = 0
    for (const { span, from, to } of clipped) {
      const ms = to - from
      const card = span.cardId ? cards.get(span.cardId) : undefined
      if (span.kind === 'agent') add(agentTopics, topicOf(card), ms)
      if (span.kind === 'me' || span.kind === 'private') add(mineTopics, topicOf(card), ms)
      if (span.kind === 'away' || span.kind === 'paused') {
        if (start !== null) awayMs += Math.max(0, to - Math.max(from, start))
      } else if (span.kind === 'private') {
        add(mine, 'private', ms)
        addItem('private', null, PRIVATE_TITLE, ms, false)
      } else if (span.kind === 'agent') {
        const key = card ? (card.label ?? 'unlabelled') : 'no-card'
        add(agents, key, ms)
        addItem(key, card?.id ?? null, card?.title ?? span.label, ms, true)
      } else if (card) {
        const key = card.label ?? 'unlabelled'
        add(mine, key, ms)
        addItem(key, card.id, card.title, ms, false)
      } else if (span.context?.meeting) {
        add(mine, 'meeting', ms)
        addItem('meeting', null, span.context.meeting, ms, false)
      } else {
        const app = span.context?.app?.name ?? UNKNOWN_APP
        for (const piece of piecesByMeeting(from, to, meetings)) {
          const pieceMs = piece.to - piece.from
          if (piece.meeting) {
            add(mine, 'meeting', pieceMs)
            addItem('meeting', null, piece.meeting.title, pieceMs, false)
          } else {
            const key = isWorkContext(span.context, input.workApps) ? 'work-no-card' : 'no-card'
            add(mine, key, pieceMs)
            addItem(key, null, app, pieceMs, false)
          }
        }
      }
    }

    for (const [key, ms] of mine) add(totalMine, key, ms)
    for (const [key, ms] of agents) add(totalAgents, key, ms)
    for (const [key, ms] of mineTopics) add(totalMineTopics, key, ms)
    for (const [key, ms] of agentTopics) add(totalAgentTopics, key, ms)
    const mineList = sorted(mine)
    return {
      day,
      start,
      mine: mineList,
      agents: sorted(agents),
      mineByTopic: sortedTopics(mineTopics),
      agentsByTopic: sortedTopics(agentTopics),
      activeMs: mineList.reduce((sum, entry) => sum + entry.ms, 0),
      awayMs,
      costUsd: day < input.costKeptFrom ? null : costOn(input.runs, range.start, range.end)
    }
  })

  return {
    from: input.from,
    to: input.to,
    at: input.now,
    days,
    mine: sorted(totalMine),
    agents: sorted(totalAgents),
    mineByTopic: sortedTopics(totalMineTopics),
    agentsByTopic: sortedTopics(totalAgentTopics),
    topics: [...new Set([...totalMineTopics.keys(), ...totalAgentTopics.keys()])].flatMap((id) => {
      const topic = id ? topics.get(id) : undefined
      return topic ? [topic] : []
    }),
    items: [...items.values()].sort((a, b) => b.ms + b.agentMs - (a.ms + a.agentMs)),
    costKeptFrom: input.costKeptFrom
  }
}

/** Every day from `from` to `to`, both included. */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = []
  const [year, month, date] = from.split('-').map(Number)
  for (let offset = 0; ; offset++) {
    const day = new Date(year, month - 1, date + offset)
    const name = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
    if (name > to) return days
    days.push(name)
  }
}

/** Each day's spans, so a long range doesn't look at every span for every day. */
function spansByDay(spans: Span[], from: string, to: string, now: number): Map<string, Span[]> {
  const first = dayRange(from).start
  const last = dayRange(to).end
  const byDay = new Map<string, Span[]>()
  for (const span of spans) {
    const end = Math.min(span.end ?? now, last)
    for (let at = Math.max(span.start, first); at < end;) {
      const day = boardDay(at)
      const list = byDay.get(day)
      if (list) list.push(span)
      else byDay.set(day, [span])
      at = dayRange(day).end
    }
  }
  return byDay
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function meetingsOf(events: CalendarEvent[]): Meeting[] {
  const seen = new Set<string>()
  const meetings: Meeting[] = []
  for (const event of events) {
    if (!countsAsMeeting(event)) continue
    const id = `${event.id}\n${event.start}\n${event.end}`
    if (seen.has(id)) continue
    seen.add(id)
    const title = event.private || !event.title.trim() ? PRIVATE_MEETING_TITLE : event.title
    meetings.push({ start: event.start, end: event.end, title })
  }
  return meetings
}

/**
 * Splits `[from, to)` where meetings start and end. When meetings overlap,
 * the one that started last wins, as when the Board decides which meeting I'm in.
 */
function piecesByMeeting(
  from: number,
  to: number,
  meetings: Meeting[]
): { from: number; to: number; meeting: Meeting | null }[] {
  const near = meetings.filter((meeting) => meeting.start < to && meeting.end > from)
  if (near.length === 0) return [{ from, to, meeting: null }]
  const cuts = new Set([from, to])
  for (const meeting of near) {
    if (meeting.start > from && meeting.start < to) cuts.add(meeting.start)
    if (meeting.end > from && meeting.end < to) cuts.add(meeting.end)
  }
  const points = [...cuts].sort((a, b) => a - b)
  const pieces: { from: number; to: number; meeting: Meeting | null }[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const at = points[index]
    const meeting =
      near
        .filter((each) => each.start <= at && at < each.end)
        .sort((a, b) => b.start - a.start)[0] ?? null
    const last = pieces[pieces.length - 1]
    if (last && last.meeting === meeting) last.to = points[index + 1]
    else pieces.push({ from: at, to: points[index + 1], meeting })
  }
  return pieces
}

function costOn(runs: AnalyticsRun[], start: number, end: number): number {
  return runs
    .filter((run) => run.at >= start && run.at < end)
    .reduce((sum, run) => sum + (run.costUsd ?? 0), 0)
}

function sortedTopics(map: Map<string | null, number>): TopicTime[] {
  return [...map]
    .filter(([, ms]) => ms > 0)
    .map(([topicId, ms]) => ({ topicId, ms }))
    .sort((a, b) => b.ms - a.ms)
}

function sorted(map: Map<AnalyticsKey, number>): AnalyticsTime[] {
  return [...map]
    .filter(([, ms]) => ms > 0)
    .map(([key, ms]) => ({ key, ms }))
    .sort((a, b) => b.ms - a.ms)
}
