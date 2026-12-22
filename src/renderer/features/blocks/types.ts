import type { Block, OpenTarget } from '@shared/model'

export interface BlockProps<B extends Block> {
  block: B
  onChange: (block: B) => void
  readOnly?: boolean
}

export type OnOpen = (target: OpenTarget) => void
