import { z } from 'zod'

/** Where an event came from. `you`: something I did on the board itself. */
export const EventSource = z.enum([
  'mac',
  'herdr',
  'git',
  'chrome',
  'github',
  'slack',
  'jira',
  'journal',
  'claude',
  'ide',
  'calendar',
  'power',
  'you'
])
export type EventSource = z.infer<typeof EventSource>

/**
 * One raw thing that happened, written by an input. Inputs never reason: they
 * say what they saw, and the timeline, rules and reasoner make sense of it.
 */
export const BoardEvent = z.object({
  /** Stable when the input can make it so (a GitHub notification id), so the same event is stored once. */
  id: z.string().min(1),
  source: EventSource,
  /** What happened, named by the input, e.g. `app-focus`, `agent-status`, `pr-merged`. */
  kind: z.string().min(1),
  /** When it happened, in ms since the epoch. */
  ts: z.number().int(),
  /** Whatever the input knows, as JSON. Each input documents its own kinds. */
  payload: z.unknown(),
  /** Link keys (see `keys.ts`), e.g. `ticket:ABC-101`. */
  keys: z.array(z.string()).default([])
})
export type BoardEvent = z.infer<typeof BoardEvent>

/** What an input emits. Without `id` the board makes a random one; without `ts` it uses the clock. */
export const BoardEventInput = BoardEvent.extend({
  id: z.string().min(1).optional(),
  ts: z.number().int().optional()
})
export type BoardEventInput = z.input<typeof BoardEventInput>

/** The kinds of `power` events. The payload is `PowerChange` (`catalog.ts`). */
export const POWER_EVENT_KINDS = ['active', 'away', 'paused'] as const

/**
 * `power` kinds for a short break in keyboard and mouse input, which is not
 * away: `idle` at the last input once none came for a minute, `input` when it
 * comes again.
 */
export const INPUT_EVENT_KINDS = ['idle', 'input'] as const
