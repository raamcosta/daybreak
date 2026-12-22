import {
  DEFAULT_BOARD_SETTINGS,
  ReasonerRun,
  dayRange,
  type BoardHealth,
  type BoardSnapshot,
  type Card,
  type CollectorStatus,
  type HerdrPaneInfo,
  type Topic
} from '@shared/board'
import type { BoardStore } from './store'
import { linkInfos } from './links'
import { summarize } from './summary'
import type { Activity } from './types'

/** The `getMeta` key the reasoner writes its last run under. */
export const REASONER_RUN_KEY = 'reasonerRun'

export interface SnapshotInput {
  /** null: the store is not open (starting, or it failed). */
  store: BoardStore | null
  day: string
  now: number
  health: BoardHealth
  activity: Pick<Activity, 'state' | 'since'> | null
  collectors: CollectorStatus[]
  /** The herdr panes open now; only today's links can open one. Unset: none. */
  panes?: HerdrPaneInfo[]
  /** Whether Claude Code still keeps a session. Unset: no closed session can be resumed. */
  sessionKept?: (sessionId: string) => boolean
}

/** Open topics, and the closed ones a shown card is in, so its chip still has a name. */
export function topicsFor(store: BoardStore, cards: Card[]): Topic[] {
  const open = store.openTopics()
  const known = new Set(open.map((topic) => topic.id))
  const closedIds = cards.flatMap((card) =>
    card.topicId && !known.has(card.topicId) ? [card.topicId] : []
  )
  return [...open, ...store.topicsById(closedIds)].sort((a, b) => a.createdAt - b.createdAt)
}

export function buildSnapshot(input: SnapshotInput): BoardSnapshot {
  const { store, day, now, health, collectors } = input
  const activity = input.activity
    ? { state: input.activity.state, since: input.activity.since }
    : { state: 'active' as const, since: now }
  if (!store) {
    return {
      date: day,
      at: now,
      health,
      cards: [],
      topics: [],
      trail: [],
      spans: [],
      now: null,
      activity,
      timeByCard: [],
      timeByApp: [],
      timeByLabel: [],
      collectors,
      reasoner: null,
      settings: DEFAULT_BOARD_SETTINGS
    }
  }
  const { start, end } = dayRange(day)
  const spans = store.spansForDay(day)
  const cards = store.cardsForDay(day)
  const open = spans.filter((span) => span.end === null && span.kind !== 'agent').at(-1)
  return {
    date: day,
    at: now,
    health,
    cards,
    topics: topicsFor(store, cards),
    trail: store.trailFor(cards.map((card) => card.id)),
    spans,
    now: open
      ? {
          context: open.context,
          label: open.label,
          kind: open.kind,
          cardId: open.cardId,
          since: open.start
        }
      : null,
    activity,
    ...summarize(spans, start, end, now),
    timeByLabel: store.labelTime(start, end, now),
    collectors,
    links: linkInfos(store, cards, input.panes, input.sessionKept),
    reasoner: store.getMeta(REASONER_RUN_KEY, ReasonerRun),
    settings: store.settings()
  }
}
