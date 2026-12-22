import { diffChars } from 'diff'
import type { Block, Proposal, WriteAction } from './model'
import { isRetroProposal } from './retro'

/** How much I changed one block between proposal.json and approved.json. */
export interface BlockEdit {
  blockId: string
  label: string
  type: Block['type']
  /** 0 = untouched, 1 = fully rewritten (or the block was removed). */
  ratio: number
  /** Changed characters for text blocks, toggled items for checklists. */
  changed: number
  before: string
  after: string
}

export interface EditSize {
  /** Only the blocks I changed. */
  blocks: BlockEdit[]
  /** Actions that were on in the proposal and that I switched off. */
  switchedOff: WriteAction[]
}

/** A block counts as a large edit from this share of change on. */
export const LARGE_EDIT_RATIO = 0.25
/** Below this many changed characters a text edit is a small fix (a typo), whatever its ratio. */
export const LARGE_EDIT_MIN_CHARS = 20

export function editSize(proposal: Proposal, approved: Proposal): EditSize {
  const blocks = proposal.blocks.flatMap((before) => {
    const edit = blockEdit(
      before,
      approved.blocks.find((b) => b.id === before.id)
    )
    return edit.ratio > 0 ? [edit] : []
  })
  const switchedOff = proposal.actions.filter(
    (action) =>
      action.enabled && approved.actions.find((a) => a.id === action.id)?.enabled === false
  )
  return { blocks, switchedOff }
}

/**
 * Whether to ask "Why did you change this?". Switching off an action always
 * counts: it means a proposed write was not wanted at all.
 */
export function isLargeEdit(proposal: Proposal, approved: Proposal): boolean {
  const size = editSize(proposal, approved)
  return size.switchedOff.length > 0 || size.blocks.some(isLargeBlockEdit)
}

/** Edits to a retro item are already the learnings, so it never asks. */
export function shouldAskWhy(proposal: Proposal, approved: Proposal): boolean {
  return !isRetroProposal(proposal) && isLargeEdit(proposal, approved)
}

export function isLargeBlockEdit(edit: BlockEdit): boolean {
  if (edit.ratio < LARGE_EDIT_RATIO) return false
  return edit.type === 'checklist' || edit.changed >= LARGE_EDIT_MIN_CHARS
}

export function hasEdits(size: EditSize): boolean {
  return size.blocks.length > 0 || size.switchedOff.length > 0
}

function blockEdit(before: Block, after: Block | undefined): BlockEdit {
  const base = {
    blockId: before.id,
    label: before.label ?? before.id,
    type: before.type,
    before: blockText(before),
    after: after ? blockText(after) : ''
  }
  if (!after || after.type !== before.type) {
    return { ...base, ratio: 1, changed: base.before.length }
  }
  if (before.type === 'checklist' && after.type === 'checklist') {
    const toggled = before.items.filter(
      (item) => after.items.find((i) => i.id === item.id)?.checked !== item.checked
    ).length
    return {
      ...base,
      ratio: before.items.length === 0 ? 0 : toggled / before.items.length,
      changed: toggled
    }
  }
  const { ratio, changed } = textChange(base.before, base.after)
  return { ...base, ratio, changed }
}

/** Share of characters added or removed, over both texts together. */
export function textChange(before: string, after: string): { ratio: number; changed: number } {
  if (before === after) return { ratio: 0, changed: 0 }
  let changed = 0
  for (const part of diffChars(before, after)) {
    if (part.added || part.removed) changed += part.value.length
  }
  return { ratio: changed / (before.length + after.length), changed }
}

/** The editable content of a block as plain text, one line per value. */
function blockText(block: Block): string {
  switch (block.type) {
    case 'markdown':
      return block.text
    case 'form':
      return block.fields.map((f) => `${f.label}: ${f.value}`).join('\n')
    case 'tableRow':
      return block.columns.map((c) => `${c.label}: ${c.value}`).join('\n')
    case 'checklist':
      return block.items.map((i) => `- [${i.checked ? 'x' : ' '}] ${i.label}`).join('\n')
    case 'links':
      return block.links.map((l) => `- ${l.label}`).join('\n')
  }
}
