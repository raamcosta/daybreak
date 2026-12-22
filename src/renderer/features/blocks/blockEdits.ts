import type { Block, OpenTarget } from '@shared/model'

export type BlockOfType<T extends Block['type']> = Extract<Block, { type: T }>

/** Replaces a block by id. Works for anything with blocks: a proposal or a thing at a gate. */
export function updateBlock<T extends { blocks: Block[] }>(holder: T, block: Block): T {
  return {
    ...holder,
    blocks: holder.blocks.map((b) => (b.id === block.id ? block : b))
  }
}

export function describeTarget(target: OpenTarget): string {
  switch (target.kind) {
    case 'url':
      return target.url
    case 'file':
      return target.path
    case 'claude-session':
      return `Claude session ${target.sessionId} in ${target.cwd}`
  }
}
