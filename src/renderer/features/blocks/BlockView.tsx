import type { Block } from '@shared/model'
import { ChecklistBlockView } from './ChecklistBlockView'
import { FormBlockView } from './FormBlockView'
import { LinksBlockView } from './LinksBlockView'
import { MarkdownBlockView } from './MarkdownBlockView'
import { TableRowBlockView } from './TableRowBlockView'
import type { BlockProps, OnOpen } from './types'

function BlockBody({
  block,
  onChange,
  readOnly,
  onOpen
}: BlockProps<Block> & { onOpen: OnOpen }): React.JSX.Element {
  switch (block.type) {
    case 'markdown':
      return (
        <MarkdownBlockView block={block} onChange={onChange} readOnly={readOnly} onOpen={onOpen} />
      )
    case 'form':
      return <FormBlockView block={block} onChange={onChange} readOnly={readOnly} />
    case 'tableRow':
      return <TableRowBlockView block={block} onChange={onChange} readOnly={readOnly} />
    case 'checklist':
      return <ChecklistBlockView block={block} onChange={onChange} readOnly={readOnly} />
    case 'links':
      return <LinksBlockView block={block} onOpen={onOpen} />
  }
}

/** One standard block with its label. */
export function BlockView(props: BlockProps<Block> & { onOpen: OnOpen }): React.JSX.Element {
  const { block } = props
  return (
    <section aria-label={block.label ?? block.id} className="space-y-1">
      {block.label && <h3 className="text-xs font-medium text-muted-foreground">{block.label}</h3>}
      <BlockBody {...props} />
    </section>
  )
}
