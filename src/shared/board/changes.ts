import { z } from 'zod'
import { CardLabel } from './labels'
import { Column, Lane } from './model'

const reason = z.string().trim().min(1)

/**
 * The changes the reasoner may return. The app checks them with this schema
 * and applies them one by one; the reasoner never rewrites the board.
 * Every change says why, and that reason goes into the card's trail.
 */
export const BoardChange = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    /** A name for this new card that later changes in the same list can use as `cardId`. */
    ref: z.string().min(1).optional(),
    title: z.string().trim().min(1),
    column: Column.default('today'),
    lane: Lane.nullable().default(null),
    links: z.array(z.string()).default([]),
    /** A new ask: shown dashed with Keep and Not mine. */
    isAsk: z.boolean().default(false),
    label: CardLabel.nullable().default(null),
    reason
  }),
  z.object({ op: z.literal('label'), cardId: z.string(), label: CardLabel, reason }),
  z.object({
    op: z.literal('rename'),
    cardId: z.string(),
    title: z.string().trim().min(1),
    reason
  }),
  z.object({
    op: z.literal('link'),
    cardId: z.string(),
    /** Keys to add to the card. */
    keys: z.array(z.string()).default([]),
    /** Spans with no key to tie to the card. */
    spanIds: z.array(z.string()).default([]),
    reason
  }),
  /** Keys and time to take off the card: they belong to other work, or to none. */
  z.object({
    op: z.literal('unlink'),
    cardId: z.string(),
    keys: z.array(z.string()).default([]),
    /** Timeline entries on this card that are not its work. */
    spanIds: z.array(z.string()).default([]),
    reason
  }),
  z.object({
    op: z.literal('move'),
    cardId: z.string(),
    column: Column,
    lane: Lane.nullable().default(null),
    reason
  }),
  z.object({ op: z.literal('merge'), fromId: z.string(), intoId: z.string(), reason }),
  /** An ask whose thread shows it is settled. */
  z.object({ op: z.literal('done'), cardId: z.string(), reason }),
  /** Not a real ask, or not mine. */
  z.object({ op: z.literal('dismiss'), cardId: z.string(), reason }),
  z.object({
    op: z.literal('createTopic'),
    /** A name for this new topic that later changes in the same list can use as `topicId`. */
    ref: z.string().min(1).optional(),
    name: z.string().trim().min(1),
    /** Cards to put in it at once. */
    cardIds: z.array(z.string()).default([]),
    reason
  }),
  z.object({
    op: z.literal('renameTopic'),
    topicId: z.string(),
    name: z.string().trim().min(1),
    reason
  }),
  z.object({ op: z.literal('closeTopic'), topicId: z.string(), reason }),
  /** null takes the card out of its topic. */
  z.object({
    op: z.literal('setTopic'),
    cardId: z.string(),
    topicId: z.string().nullable(),
    reason
  }),
  /**
   * A journal goal's card is really a topic: it becomes one, named after the
   * goal unless `name` says else, with `cardIds` in it, and the card goes.
   */
  z.object({
    op: z.literal('goalToTopic'),
    cardId: z.string(),
    ref: z.string().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    cardIds: z.array(z.string()).default([]),
    reason
  })
])
export type BoardChange = z.infer<typeof BoardChange>

/**
 * Where a new Claude session for a card would open in herdr: beside `tab`,
 * or in a new tab of `workspace` when it is null.
 */
export const HerdrPlaceAnswer = z.object({
  card: z.string(),
  workspace: z.string(),
  tab: z.string().nullable().default(null),
  cwd: z.string()
})
export type HerdrPlaceAnswer = z.infer<typeof HerdrPlaceAnswer>

/** The reasoner's whole answer. */
export const BoardChanges = z.object({
  changes: z.array(BoardChange),
  /** Spots for the cards it was asked to place. */
  places: z.array(HerdrPlaceAnswer).default([]),
  /** A sentence for me, when I asked for something. */
  message: z.string().trim().min(1).optional()
})
export type BoardChanges = z.infer<typeof BoardChanges>
