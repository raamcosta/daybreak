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
    calendar: days.flatMap((day) => agendaOf(store, day)),
    runs: store.claudeRuns(start, end),
    costKeptFrom,
    workApps: store.settings().workApps
  })
}

/** The day's calendar, from the latest agenda each calendar source sent for it. */
function agendaOf(store: BoardStore, day: string): CalendarEvent[] {
  const bySource = new Map<string, CalendarEvent[]>()
  for (const event of store.eventsWithField('calendar', 'agenda', 'day', day, 50)) {
    const agenda = CalendarAgenda.safeParse(event.payload)
    if (agenda.success && !bySource.has(agenda.data.from)) {
      bySource.set(agenda.data.from, agenda.data.events)
    }
  }
  return [...bySource.values()].flat()
}
