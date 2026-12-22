import { z } from 'zod'
import { DAY_PATTERN } from './days'
import { CardLabel } from './labels'
import { PastDayMode } from './history'
import { Column, Lane } from './model'

// Requests come from the page, so main checks them with these schemas.
export const BoardDay = z.string().regex(DAY_PATTERN)
export const CardRef = z.object({ cardId: z.string().min(1) })
export const MoveCardRequest = CardRef.extend({ column: Column, lane: Lane.nullable() })
/** `beforeId` null: last in the place. */
export const PlaceCardRequest = MoveCardRequest.extend({ beforeId: z.string().min(1).nullable() })
export const RenameCardRequest = CardRef.extend({ title: z.string().trim().min(1) })
export const LinkRequest = CardRef.extend({ key: z.string().min(1) })
export const MergeCardRequest = CardRef.extend({ intoId: z.string().min(1) })
export type MergeCardRequest = z.infer<typeof MergeCardRequest>
/** A Claude session or herdr pane link, whose tab to bring up. */
export const OpenInHerdrRequest = z.object({ key: z.string().min(1) })
export type OpenInHerdrRequest = z.infer<typeof OpenInHerdrRequest>
export const OpenNewClaudeRequest = z.object({ cardId: z.string().min(1) })
export type OpenNewClaudeRequest = z.infer<typeof OpenNewClaudeRequest>
/** Where the new session opened: the workspace and tab names. */
export interface OpenNewClaudeResult {
  workspace: string | null
  tab: string | null
}
/** A stretch of my time today, onto a card I have or a new one with this title. */
export const LinkTimeRequest = z.union([
  z.object({ spanId: z.string().min(1), cardId: z.string().min(1) }),
  z.object({ spanId: z.string().min(1), title: z.string().trim().min(1) })
])
export type LinkTimeRequest = z.infer<typeof LinkTimeRequest>
/** A stretch of my time today that has ended. */
export const SpanRef = z.object({ spanId: z.string().min(1) })
export type SpanRef = z.infer<typeof SpanRef>

export const AddCardRequest = z.object({
  title: z.string().trim().min(1),
  column: Column.default('today'),
  lane: Lane.nullable().default(null)
})

export const TopicRef = z.object({ topicId: z.string().min(1) })
/** `cardId`: also put this card in the new topic. */
export const CreateTopicRequest = z.object({
  name: z.string().trim().min(1),
  cardId: z.string().min(1).nullable().default(null)
})
export const RenameTopicRequest = TopicRef.extend({ name: z.string().trim().min(1) })
export const CloseTopicRequest = TopicRef.extend({ closed: z.boolean() })
/** Every card of `topicId` goes into `intoId`, and `topicId` closes. */
export const MergeTopicRequest = TopicRef.extend({ intoId: z.string().min(1) })
/** `topicId` null: out of any topic. */
export const SetCardTopicRequest = CardRef.extend({ topicId: z.string().min(1).nullable() })
export type CreateTopicRequest = z.input<typeof CreateTopicRequest>
export type RenameTopicRequest = z.infer<typeof RenameTopicRequest>
export type CloseTopicRequest = z.infer<typeof CloseTopicRequest>
export type MergeTopicRequest = z.infer<typeof MergeTopicRequest>
export type SetCardTopicRequest = z.infer<typeof SetCardTopicRequest>

export type MoveCardRequest = z.infer<typeof MoveCardRequest>
export type PlaceCardRequest = z.infer<typeof PlaceCardRequest>
export type RenameCardRequest = z.infer<typeof RenameCardRequest>
export type LinkRequest = z.infer<typeof LinkRequest>
export type AddCardRequest = z.input<typeof AddCardRequest>
/** `force`: check every polled input now, even one that checked a moment ago. */
export const RefreshRequest = z.object({ force: z.boolean() })
export type RefreshRequest = z.infer<typeof RefreshRequest>
export type CardRequest = z.infer<typeof CardRef>

/** The Board events window's first load: how many of the latest events and trail entries. */
export const InspectRequest = z.object({ limit: z.number().int().min(1).max(5000) })
export type InspectRequest = z.infer<typeof InspectRequest>

export const LabelCardRequest = CardRef.extend({ label: CardLabel.nullable() })
export type LabelCardRequest = z.infer<typeof LabelCardRequest>

/** My time per label from the start of `from` to the end of `to`, both `YYYY-MM-DD`. */
export const LabelTimeRequest = z.object({ from: BoardDay, to: BoardDay })
export type LabelTimeRequest = z.infer<typeof LabelTimeRequest>

export const UsageRequest = z.object({ from: BoardDay, to: BoardDay })
export type UsageRequest = z.infer<typeof UsageRequest>

/** A past day, `YYYY-MM-DD`, replayed with the rules of today or as it was saved. */
export const PastDayRequest = z.object({ date: BoardDay, mode: PastDayMode })
export type PastDayRequest = z.infer<typeof PastDayRequest>
