import type { Proposal } from './model'

/**
 * A retro item lives with the routine's own items
 * (`items/<period>/<routineId>/learnings`), so it shows in that routine's list.
 * What marks it is its one write action: it uses this reserved tool, which
 * no plan run may use. The app applies it itself, with no execute run.
 */
export const RETRO_TOOL = 'daybreak:write-learnings'
export const RETRO_ITEM_ID = 'learnings'
export const RETRO_BLOCK_ID = 'learnings'
export const RETRO_ACTION_ID = 'write-learnings'

export function isRetroProposal(proposal: Pick<Proposal, 'actions'>): boolean {
  return proposal.actions.some((action) => action.tool === RETRO_TOOL)
}

/** The full new `learnings.md` text in a retro proposal, or undefined when it has none. */
export function retroLearningsText(proposal: Proposal): string | undefined {
  const block = proposal.blocks.find((b) => b.id === RETRO_BLOCK_ID)
  return block?.type === 'markdown' ? block.text : undefined
}
