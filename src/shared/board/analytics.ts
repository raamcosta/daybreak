import { z } from 'zod'
import { BoardDay } from './requests'
import type { LabelTimeKey } from './labels'

/**
 * What a stretch of time counts as in the Analytics tab: a card label,
 * `unlabelled` (on a card with no label), `work-no-card` (on no card, in a
 * work app), `no-card` (on no card, anywhere else) or
 * `private` (an ignored app or title). Every minute counts under one key.
 */
export type AnalyticsKey = LabelTimeKey | 'private'

/** Whole days, `from` to `to`, both `YYYY-MM-DD`. A little over a year at most. */
export const AnalyticsRequest = z
  .object({ from: BoardDay, to: BoardDay })
  .refine((range) => range.from <= range.to, 'from must not be after to')
export type AnalyticsRequest = z.infer<typeof AnalyticsRequest>

/** At most this many days per request, so the year grid fits with room to spare. */
export const ANALYTICS_MAX_DAYS = 400

export interface AnalyticsTime {
  key: AnalyticsKey
  ms: number
}

/** Time in one topic; `topicId` null is "No topic": time on no card, or on a card in no topic. */
export interface TopicTime {
  topicId: string | null
  ms: number
}

/** A topic the range has time in, for its name and colour. */
export interface AnalyticsTopic {
  id: string
  name: string
  colour: number
}

export interface AnalyticsDay {
  /** `YYYY-MM-DD`. */
  day: string
  /** My first moment at the Mac from 07:00 on; null: nothing tracked that day. */
  start: number | null
  /** My time per key, longest first. Private time is in here too. */
  mine: AnalyticsTime[]
  /** Agent time per key, longest first. Agents can overlap, so this can pass 24 h. */
  agents: AnalyticsTime[]
  /** The same time as `mine` and `agents`, per topic instead of per key. */
  mineByTopic: TopicTime[]
  agentsByTopic: TopicTime[]
  /** The sum of `mine`. */
  activeMs: number
  /** Away and paused, from `start` on. */
  awayMs: number
  /** What the Board's own Claude runs cost that day. null: runs from then are no longer kept. */
  costUsd: number | null
}

/**
 * Time on one thing behind a key, over the whole range. A card has its id;
 * time on no card is split by app, and calendar meetings with no card by
 * meeting title, with `cardId` null.
 */
export interface AnalyticsItem {
  key: AnalyticsKey
  cardId: string | null
  /** The card's topic; null for no topic or no card. */
  topicId: string | null
  title: string
  ms: number
  agentMs: number
}

export interface BoardAnalytics {
  from: string
  to: string
  /** The clock when it was made. */
  at: number
  /** One entry per day from `from` to `to`, oldest first, empty days included. */
  days: AnalyticsDay[]
  /** Totals over the whole range, longest first. */
  mine: AnalyticsTime[]
  agents: AnalyticsTime[]
  mineByTopic: TopicTime[]
  agentsByTopic: TopicTime[]
  /** The topics that have time in the range. */
  topics: AnalyticsTopic[]
  /** What is behind each key, longest first. */
  items: AnalyticsItem[]
  /** The first day Claude runs are still kept for; days before it have no cost. */
  costKeptFrom: string
}
