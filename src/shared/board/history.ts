import { z } from 'zod'
import { CardLabel } from './labels'
import { BoardSnapshot, Column, Lane } from './model'
import type { BoardSettings } from './settings'

/**
 * About six months. Raw events and the decision log are kept this long, so
 * a day this recent can be replayed; older days only have their saved board.
 */
export const HISTORY_DAYS = 183

/** Only my decisions and Claude's are logged: rules and events are worked out again on replay. */
export const DecisionActor = z.enum(['you', 'claude'])
export type DecisionActor = z.infer<typeof DecisionActor>

/** A stretch of time Claude tied to a card, by its time, since replayed spans get new ids. */
export const DecisionSpan = z.object({ start: z.number().int(), end: z.number().int().nullable() })
export type DecisionSpan = z.infer<typeof DecisionSpan>

const place = { column: Column, lane: Lane.nullable() }

/** What was done, without who, when or to which card. */
export const DecisionChange = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    title: z.string(),
    ...place,
    isAsk: z.boolean().default(false),
    label: CardLabel.nullable().default(null)
  }),
  z.object({ op: z.literal('move'), ...place }),
  /** Moved to a place, just before another card (last when `beforeId` is null). */
  z.object({
    op: z.literal('place'),
    ...place,
    beforeId: z.string().nullable(),
    beforeLinks: z.array(z.string()).default([])
  }),
  z.object({ op: z.literal('rename'), title: z.string() }),
  /** The card went into this topic, or out of any (null). */
  z.object({ op: z.literal('topic'), topicId: z.string().nullable() }),
  /** A goal card became this topic: the card leaves the board, the goal now maps to the topic. */
  z.object({ op: z.literal('goalTopic'), topicId: z.string() }),
  // The ops below are about a topic, not a card: the decision's `cardId` is the topic's id.
  z.object({ op: z.literal('topicCreate'), name: z.string() }),
  z.object({ op: z.literal('topicRename'), name: z.string() }),
  z.object({ op: z.literal('topicClose') }),
  z.object({ op: z.literal('topicReopen') }),
  z.object({ op: z.literal('label'), label: CardLabel.nullable() }),
  z.object({
    op: z.literal('link'),
    keys: z.array(z.string()),
    spans: z.array(DecisionSpan).default([])
  }),
  z.object({
    op: z.literal('unlink'),
    keys: z.array(z.string()),
    /** Time taken off the card, which then has none. */
    spans: z.array(DecisionSpan).default([])
  }),
  z.object({ op: z.literal('done') }),
  z.object({ op: z.literal('bottom') }),
  z.object({ op: z.literal('keep') }),
  z.object({ op: z.literal('dismiss') }),
  /** This card went into `intoId`. */
  z.object({
    op: z.literal('merge'),
    intoId: z.string(),
    intoLinks: z.array(z.string()).default([])
  }),
  /** My time in these stretches was away from the Mac. About no card: the decision's `cardId` is empty. */
  z.object({ op: z.literal('away'), spans: z.array(DecisionSpan) })
])
export type DecisionChange = z.infer<typeof DecisionChange>
export type DecisionOp = DecisionChange['op']

/** Decisions about a topic itself; their `cardId` holds the topic's id. */
export const TOPIC_DECISION_OPS = [
  'topicCreate',
  'topicRename',
  'topicClose',
  'topicReopen'
] as const
export type TopicDecisionOp = (typeof TOPIC_DECISION_OPS)[number]
export function isTopicDecision(
  change: DecisionChange
): change is Extract<DecisionChange, { op: TopicDecisionOp }> {
  return (TOPIC_DECISION_OPS as readonly string[]).includes(change.op)
}

/**
 * One thing I or Claude did to a card. `links` are the card's links at that
 * moment: a replay that makes the card under another id still finds it by them.
 */
export const Decision = z.object({
  ts: z.number().int(),
  actor: DecisionActor,
  cardId: z.string(),
  links: z.array(z.string()),
  /** Claude's reason, for the trail. Mine are written again from the change. */
  reason: z.string().nullable().default(null),
  /** Claude's, from an Ask AI plan I applied: a replay lets it past my locks too. */
  asked: z.boolean().default(false),
  change: DecisionChange
})
export type Decision = z.infer<typeof Decision>
export type DecisionInput = z.input<typeof Decision>

/** A decision a replay could not place on any card, so it left it out. */
export const SkippedDecision = z.object({
  ts: z.number().int(),
  actor: DecisionActor,
  op: z.string(),
  cardId: z.string(),
  why: z.string()
})
export type SkippedDecision = z.infer<typeof SkippedDecision>

/**
 * A day's board as it was: the cards in their places and order, the
 * timeline and the day's totals. Saved once per local day, and written over
 * on each change that day, so the last write is how the day ended.
 */
export const DayRecord = BoardSnapshot.pick({
  date: true,
  at: true,
  cards: true,
  topics: true,
  trail: true,
  spans: true,
  timeByCard: true,
  timeByApp: true,
  timeByLabel: true,
  links: true
})
export type DayRecord = z.infer<typeof DayRecord>

/** How to show a past day. */
export const PastDayMode = z.enum([
  /** The saved events again, through today's rules, with my and Claude's decisions. */
  'replay',
  /** The board saved that day. */
  'saved'
])
export type PastDayMode = z.infer<typeof PastDayMode>

/** A past day's board, for the day picker and for anything that looks back (analytics). */
export const PastDay = z.object({
  date: z.string(),
  mode: PastDayMode,
  /** null: nothing to show in this mode (see `message`). */
  record: DayRecord.nullable(),
  /** Decisions a replay could not place on any card. Empty for a saved board. */
  skipped: z.array(SkippedDecision),
  /** The day's raw events are still kept, so "Today's rules" can replay it. */
  canReplay: z.boolean(),
  /** A board was saved that day, so "As it was" can show it. */
  hasSaved: z.boolean(),
  message: z.string().nullable()
})
export type PastDay = z.infer<typeof PastDay>

/**
 * Fills in what a saved day board doesn't keep, so the Board screen can show
 * it the way it shows today: no "now", no inputs, nothing from Claude.
 */
export function snapshotOfRecord(record: DayRecord, settings: BoardSettings): BoardSnapshot {
  return {
    ...record,
    health: { state: 'ok', message: null },
    now: null,
    activity: { state: 'away', since: record.at },
    collectors: [],
    reasoner: null,
    settings
  }
}
