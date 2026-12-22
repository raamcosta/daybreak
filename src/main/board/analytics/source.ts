import {
  ANALYTICS_MAX_DAYS,
  CalendarAgenda,
  boardDay,
  dayRange,
  type AnalyticsRequest,
  type BoardAnalytics,
  type CalendarEvent
} from '@shared/board'
import { CLAUDE_RUN_RETENTION_DAYS, type BoardStore } from '../store/store'
import { buildAnalytics, eachDay, type AnalyticsCard } from './aggregate'

const DAY_MS = 24 * 60 * 60 * 1000

/** Reads what the Analytics tab needs for a range from the store, read only. No store: all empty. */
export function analyticsFromStore(
  store: BoardStore | null,
  request: AnalyticsRequest,
  now: number
): BoardAnalytics {
  const days = eachDay(request.from, request.to)
  if (days.length > ANALYTICS_MAX_DAYS) {
    throw new Error(`At most ${ANALYTICS_MAX_DAYS} days at a time, not ${days.length}`)
  }
  if (!store) {
    const today = boardDay(now)
    return buildAnalytics({
      ...request,
      now,
      spans: [],
      cards: [],
      topics: [],
      calendar: [],
      runs: [],
      costKeptFrom: today,
      workApps: []
    })
  }
  const start = dayRange(request.from).start
  const end = dayRange(request.to).end
  const spans = store.spansBetween(start, end)

  const cards: AnalyticsCard[] = []
  for (const id of new Set(spans.map((span) => span.cardId))) {
    const card = id ? store.getCard(id) : null
    if (card) {
      cards.push({ id: card.id, title: card.title, label: card.label, topicId: card.topicId })
    }
  }
  const topics = store
    .topicsById(cards.flatMap((card) => (card.topicId ? [card.topicId] : [])))
    .map((topic) => ({ id: topic.id, name: topic.name, colour: topic.colour }))

  const firstRun = store.firstClaudeRunAt()
  const cutoff = boardDay(now - CLAUDE_RUN_RETENTION_DAYS * DAY_MS)
  const costKeptFrom = firstRun === null ? boardDay(now) : [cutoff, boardDay(firstRun)].sort()[1]

  return buildAnalytics({
    from: request.from,
    to: request.to,
    now,
    spans,
    cards,
    topics,
    calendar: calendarOf(store, days),
    runs: store.claudeRuns(start, end),
    costKeptFrom,
    workApps: store.settings().workApps
  })
}

/** Each day's calendar, from the latest agenda each calendar source sent for it. */
function calendarOf(store: BoardStore, days: string[]): CalendarEvent[] {
  const [first, last] = [days[0], days.at(-1)]
  if (!first || !last) return []
  const byDay = new Map<string, Map<string, CalendarEvent[]>>()
  // One read for the whole range: a read per day goes through every agenda each time.
  for (const event of store.eventsForDays('calendar', 'agenda', first, last)) {
    const agenda = CalendarAgenda.safeParse(event.payload)
    if (!agenda.success) continue
    const { day, from, events } = agenda.data
    const bySource = byDay.get(day) ?? new Map<string, CalendarEvent[]>()
    if (!bySource.has(from)) bySource.set(from, events)
    byDay.set(day, bySource)
  }
  return days.flatMap((day) => [...(byDay.get(day)?.values() ?? [])].flat())
}
