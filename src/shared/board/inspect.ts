import type { ClaudeSession } from './catalog'
import type { BoardEvent } from './events'
import type { CardLabel } from './labels'
import type {
  ActivityKind,
  Column,
  Context,
  Lane,
  ReasonerRun,
  SpanKind,
  TrailEntry
} from './model'

/**
 * What the Board knows and thinks right now, for the Board events window: so
 * I can see why it decides what it decides. Read only, and only for that
 * window. Types only: the preload loads this file through `ipc.ts`.
 */

export interface ThinkingCard {
  id: string
  title: string
  column: Column
  lane: Lane | null
}

/** What I'm on, as the engine worked it out. */
export interface ThinkingObservation {
  kind: 'me' | 'private'
  label: string
  describe: string
  context: Context
  /** Every key that may find a card, strongest first. */
  matchKeys: string[]
  /** The keys a card found for this gains; a card may be made only when there are some. */
  joinKeys: string[]
  branchKey: string | null
  sessionKey: string | null
  titleHint: string | null
}

export interface BoardThinking {
  at: number
  activity: { state: ActivityKind; since: number }
  /** The open span of mine, and what it is linked to. */
  span: {
    id: string
    kind: SpanKind
    label: string
    start: number
    card: ThinkingCard | null
  } | null
  /** What is behind the open span; null when away or paused. */
  observation: ThinkingObservation | null
  /** A switch that is not a span yet: it becomes one at `foldsAt` if I stay. */
  pending: { kind: SpanKind; label: string; since: number; foldsAt: number } | null
  /** The card that would take Focused, and when; `settled` once it was decided. */
  focus: {
    card: ThinkingCard | null
    since: number
    dueAt: number | null
    settled: boolean
  } | null
  /** The card in Focused now, if any. */
  focused: ThinkingCard | null
  /** The Claude session in the focused herdr pane, as its transcript says. */
  session: ClaudeSession | null
}

/** A trail entry with its card's title, so it reads on its own. */
export interface InspectTrailEntry extends TrailEntry {
  cardTitle: string
  cardLabel: CardLabel | null
}

/** Pushed to the Board events window after each change (at most every ~500 ms). */
export interface BoardInspectUpdate {
  /** Stored since the last update, oldest first. */
  events: BoardEvent[]
  /** Card trail entries written since the last update, oldest first. */
  trail: InspectTrailEntry[]
  thinking: BoardThinking | null
  reasoner: ReasonerRun | null
}

/** The window's first load: the latest events and trail entries, oldest first. */
export type BoardInspect = BoardInspectUpdate
