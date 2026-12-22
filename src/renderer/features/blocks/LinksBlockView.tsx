import { ExternalLink, FileText, SquareTerminal } from 'lucide-react'
import type { OpenTarget } from '@shared/model'
import { Button } from '@renderer/components/ui/button'
import { describeTarget, type BlockOfType } from './blockEdits'
import type { OnOpen } from './types'

const icons: Record<OpenTarget['kind'], React.ComponentType> = {
  url: ExternalLink,
  file: FileText,
  'claude-session': SquareTerminal
}

export function LinksBlockView({
  block,
  onOpen
}: {
  block: BlockOfType<'links'>
  onOpen: OnOpen
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-1.5">
      {block.links.map((link, i) => {
        const Icon = icons[link.target.kind]
        return (
          <Button
            key={i}
            variant="outline"
            size="sm"
            title={describeTarget(link.target)}
            onClick={() => onOpen(link.target)}
          >
            <Icon />
            {link.label}
          </Button>
        )
      })}
    </div>
  )
}
