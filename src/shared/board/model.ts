import { z } from 'zod'
import { CardLabel, LabelTime } from './labels'
import { BoardSettings } from './settings'

/** What I'm on right now. Every part is optional: inputs fill in what they know. */
export const Context = z.object({
  app: z.object({ bundleId: z.string(), name: z.string() }).nullable().default(null),
  /** Only when window titles are turned on, and never for ignored apps. */
  windowTitle: z.string().nullable().default(null),
  /** The focused herdr workspace, tab and pane, when the terminal has focus. */
  herdr: z
    .object({
      workspace: z.string(),
      tab: z.string(),
      pane: z.string(),
      /** The Claude Code session in the pane, when one runs there. */
      session: z.string().nullable().optional()
    })
    .nullable()
    .default(null),
  repo: z.object({ path: z.string(), branch: z.string() }).nullable().default(null),
  chrome: z.object({ url: z.string(), title: z.string() }).nullable().default(null),
  /** The calendar meeting I was in while the Mac had no input, by its title. */
  meeting: z.string().nullable().optional(),
  /** An ignored app or title: shown as "Private", time only, and never sent to Claude. */
  private: z.boolean().default(false)
})
export type Context = z.infer<typeof Context>
/** A context as inputs write it: missing parts are filled with null. */
export type ContextInput = z.input<typeof Context>

/**
 * `me`: I worked on something. `agent`: an agent worked on its own (stored
 * apart from my time). `away`: locked, asleep or idle. `paused`: tracking was
 * paused. `private`: an ignored app.
 */
export const SpanKind = z.enum(['me', 'agent', 'away', 'paused', 'private'])
export type SpanKind = z.infer<typeof SpanKind>

/** A stretch of time on one context. This is the history. */
export const Span = z.object({
  id: z.string(),
  start: z.number().int(),
  /** null: still going. */
  end: z.number().int().nullable(),
  kind: SpanKind,
  context: Context.nullable(),
  /** A short line for the UI, e.g. "Ghostty · daybreak @ board". */
  label: z.string(),
  /** null: "Not linked". */
  cardId: z.string().nullable()
})
export type Span = z.infer<typeof Span>

export const Column = z.enum(['today', 'in_progress', 'done'])
export type Column = z.infer<typeof Column>

/** The lanes of "In progress". */
export const Lane = z.enum([
  'focused',
  'agents',
  'waiting_me',
  'waiting_others',
  'ongoing',
  'parked'
])
export type Lane = z.infer<typeof Lane>

/** The number of task colours (`--t1` to `--t6` in the mockup). */
export const CARD_COLOURS = 6

/** The fields I locked by changing them myself. Rules and the reasoner can't change a locked field. */
export const CardLocks = z.object({
  /** Column and lane. */
  place: z.boolean(),
  title: z.boolean(),
  label: z.boolean(),
  /** Older saved boards have no topics, so this defaults. */
  topic: z.boolean().default(false)
})
export type CardLocks = z.infer<typeof CardLocks>

export const Card = z.object({
  id: z.string(),
  title: z.string(),
  column: Column,
  /** Only in "In progress"; null in the other columns. */
  lane: Lane.nullable(),
  /** 0 to CARD_COLOURS - 1. */
  colour: z.number().int().min(0),
  /** Link keys (see `keys.ts`). */
  links: z.array(z.string()),
  /** null: no label yet. */
  label: CardLabel.nullable(),
  /** A new ask that Claude found: dashed, with Keep and Not mine. */
  isAsk: z.boolean(),
  /** Not done, and made before the day the snapshot is for. */
  fromYesterday: z.boolean(),
  createdAt: z.number().int(),
  doneAt: z.number().int().nullable(),
  locks: CardLocks,
  /**
   * Its home is Ongoing: work that never really ends. It goes back there
   * after Focused or Agents working, and facts (a merged PR) don't close it.
   */
  ongoing: z.boolean(),
  /** The topic it belongs to, if any (see `Topic`). */
  topicId: z.string().nullable().default(null)
})
export type Card = z.infer<typeof Card>

/** The fields of a topic I set myself. Rules and the reasoner can't change them. */
export const TopicLocks = z.object({
  name: z.boolean(),
  /** I closed or reopened it. */
  closed: z.boolean()
})
export type TopicLocks = z.infer<typeof TopicLocks>

/**
 * A short-lived chunk of work that several cards belong to, like
 * "Onboarding": two PR reviews, a meeting and a Slack thread. Narrower and
 * shorter than a label, which says the kind of work. A card has one topic at most.
 */
export const Topic = z.object({
  id: z.string(),
  name: z.string(),
  /** 0 to CARD_COLOURS - 1, like a card's. */
  colour: z.number().int().min(0),
  createdAt: z.number().int(),
  /** null: still open. */
  closedAt: z.number().int().nullable(),
  locks: TopicLocks
})
export type Topic = z.infer<typeof Topic>

/** Who made a change. `event`: a fact from an input (a PR merged). */
export const Actor = z.enum(['event', 'rules', 'claude', 'you'])
export type Actor = z.infer<typeof Actor>

/** One line of a card's "Why it's here". */
export const TrailEntry = z.object({
  cardId: z.string(),
  ts: z.number().int(),
  actor: Actor,
  text: z.string(),
  /** The events that led to it, if any. */
  eventIds: z.array(z.string())
})
export type TrailEntry = z.infer<typeof TrailEntry>

export const CollectorMode = z.enum(['push', 'poll'])
export type CollectorMode = z.infer<typeof CollectorMode>

export const CollectorState = z.enum(['live', 'polling', 'off', 'error', 'needs-setup'])
export type CollectorState = z.infer<typeof CollectorState>

/** How one input is doing, for the sidebar. */
export const CollectorStatus = z.object({
  id: z.string(),
  label: z.string(),
  mode: CollectorMode,
  state: CollectorState,
  lastEventAt: z.number().int().nullable(),
  lastPollAt: z.number().int().nullable(),
  /** e.g. "Turn on Accessibility in Board settings", or the last error. */
  message: z.string().nullable(),
  /** A polled input that is checking right now. */
  busy: z.boolean().optional()
})
export type CollectorStatus = z.infer<typeof CollectorStatus>

export const ActivityKind = z.enum(['active', 'away', 'paused'])
export type ActivityKind = z.infer<typeof ActivityKind>

/** Why the activity state changed. */
export const ActivityReason = z.enum([
  'start',
  'lock',
  'unlock',
  'sleep',
  'wake',
  'idle',
  'input',
  'pause',
  'resume',
  /** No input, but a calendar meeting is on: I'm in it, not away. */
  'meeting'
])
export type ActivityReason = z.infer<typeof ActivityReason>

/** The last run of the reasoner, for the sidebar. */
export const ReasonerRun = z.object({
  at: z.number().int(),
  ok: z.boolean(),
  /** How many changes it proposed, and how many were applied. */
  proposed: z.number().int(),
  applied: z.number().int(),
  message: z.string().nullable()
})
export type ReasonerRun = z.infer<typeof ReasonerRun>

/** `error`: the Board could not start (e.g. its database). `off`: turned off in settings. */
export const BoardHealth = z.object({
  state: z.enum(['starting', 'ok', 'off', 'error']),
  message: z.string().nullable()
})
export type BoardHealth = z.infer<typeof BoardHealth>

/** How a link looks on a chip: `ok` green, `bad` red, `agent` purple. */
export const LinkTone = z.enum(['neutral', 'ok', 'bad', 'agent'])
export type LinkTone = z.infer<typeof LinkTone>

/**
 * What the inputs last said about one link key of a card, so the screen can
 * show "PR #330 · CI passing" or the herdr tab's name. Every part is
 * optional: a key no input has reported on has no entry.
 */
export const LinkInfo = z.object({
  key: z.string(),
  /** e.g. the PR title, the Jira summary, the herdr tab, the Slack channel. */
  title: z.string().nullable(),
  /** A page to open in the browser, when the key itself is not a URL (a Jira issue). */
  url: z.string().nullable(),
  /** Short, e.g. "CI passing", "Merged", "working", "In Review". */
  state: z.string().nullable(),
  tone: LinkTone,
  /** The latest Slack message, for asks. */
  quote: z.object({ author: z.string(), text: z.string(), ts: z.number().int() }).nullable(),
  /** The herdr pane this session or pane is open in right now, so the link can open its tab. */
  pane: z
    .object({
      workspaceId: z.string(),
      tabId: z.string(),
      tab: z.string().nullable(),
      /** The name I gave the pane in herdr, if any. */
      name: z.string().nullable().default(null),
      status: z.string().nullable()
    })
    .nullable()
    .default(null),
  /** A Claude session whose pane is closed, but Claude Code still keeps it: the link can resume it. */
  resumable: z.boolean().default(false)
})
export type LinkInfo = z.infer<typeof LinkInfo>

/** Everything the Board screen needs for one day. */
export const BoardSnapshot = z.object({
  /** `YYYY-MM-DD`. */
  date: z.string(),
  /** The clock when it was made; durations of open spans run up to here. */
  at: z.number().int(),
  health: BoardHealth,
  /** Cards not done, and cards done on this day. Dismissed asks are left out. */
  cards: z.array(Card),
  /** Open topics, and closed ones that a card in `cards` is in. Oldest first. */
  topics: z.array(Topic).default([]),
  /** "Why it's here" of those cards, oldest first. */
  trail: z.array(TrailEntry),
  /** Spans that overlap the day, oldest first, agent spans included. */
  spans: z.array(Span),
  /** The open span of mine (not an agent's), or null. */
  now: z
    .object({
      context: Context.nullable(),
      label: z.string(),
      kind: SpanKind,
      cardId: z.string().nullable(),
      since: z.number().int()
    })
    .nullable(),
  activity: z.object({ state: ActivityKind, since: z.number().int() }),
  /** My time and agent time per card on this day. `cardId` null: "Not linked". Longest first. */
  timeByCard: z.array(
    z.object({ cardId: z.string().nullable(), ms: z.number(), agentMs: z.number() })
  ),
  /** My time per app on this day ("Private" for ignored apps). Longest first. */
  timeByApp: z.array(z.object({ app: z.string(), ms: z.number() })),
  /** My time per card label on this day. Longest first. */
  timeByLabel: z.array(LabelTime),
  collectors: z.array(CollectorStatus),
  /** What is known about the cards' link keys. Missing: nothing known. */
  links: z.array(LinkInfo).optional(),
  reasoner: ReasonerRun.nullable(),
  settings: BoardSettings
})
export type BoardSnapshot = z.infer<typeof BoardSnapshot>

export const COLUMN_NAMES: Record<Column, string> = {
  today: 'Today',
  in_progress: 'In progress',
  done: 'Done'
}

export const LANE_NAMES: Record<Lane, string> = {
  focused: 'Focused',
  agents: 'Agents working',
  waiting_me: 'Waiting for me',
  waiting_others: 'Waiting on others',
  ongoing: 'Ongoing',
  parked: 'Parked'
}

/** The lanes in the order the screen shows them. */
export const LANES: Lane[] = [
  'focused',
  'agents',
  'waiting_me',
  'waiting_others',
  'ongoing',
  'parked'
]
export const COLUMNS: Column[] = ['today', 'in_progress', 'done']

/** e.g. "Waiting for me", or "Today". */
export function placeName(column: Column, lane: Lane | null): string {
  return column === 'in_progress' && lane ? LANE_NAMES[lane] : COLUMN_NAMES[column]
}
