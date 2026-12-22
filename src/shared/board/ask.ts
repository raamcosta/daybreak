import { z } from 'zod'

/** A change to the board I ask the AI for in my own words, about one card or the whole board. */
export const AskRequest = z.object({
  cardId: z.string().min(1).nullable().default(null),
  text: z.string().trim().min(1).max(2000)
})
export type AskRequest = z.input<typeof AskRequest>

export const ApplyAskRequest = z.object({ id: z.string().min(1) })
export type ApplyAskRequest = z.infer<typeof ApplyAskRequest>

/** What the AI would do, for me to apply or drop. Nothing changed yet. */
export interface AskProposal {
  id: string
  /** One plain line per change, in the AI's order. Empty: it found nothing to do. */
  steps: string[]
  /** What it says about the plan, or why it can't do it. */
  note: string | null
}

/** All of the plan applied, or none of it and the first step that was refused. */
export type AskResult = { ok: true; applied: number } | { ok: false; failed: string }
