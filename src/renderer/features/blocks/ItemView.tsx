import { CircleAlert, CircleCheck, CircleX, Info } from 'lucide-react'
import type { Proposal } from '@shared/model'
import { cn } from '@renderer/lib/utils'
import { BlockView } from './BlockView'
import { MarkdownPreview } from './MarkdownBlockView'
import { updateBlock } from './blockEdits'
import type { OnOpen } from './types'

const statusIcons: Record<
  Proposal['status'],
  { icon: React.ComponentType<{ className?: string }>; className: string; label: string }
> = {
  info: { icon: Info, className: 'text-info', label: 'Info' },
  success: { icon: CircleCheck, className: 'text-success', label: 'Success' },
  warning: { icon: CircleAlert, className: 'text-warning', label: 'Warning' },
  error: { icon: CircleX, className: 'text-error', label: 'Error' }
}

export interface ItemViewProps {
  proposal: Proposal
  routineTitle: string
  /** ISO time the item was created; shown as a short time next to the routine name. */
  createdAt: string
  onChange: (proposal: Proposal) => void
  onOpen: OnOpen
  /** Forces read-only, e.g. for approved or done items. Reports and reminders are always read-only. */
  readOnly?: boolean
  /** Replaces the default letter avatar. */
  avatar?: React.ReactNode
  /** Extra controls at the end of the header line. */
  headerActions?: React.ReactNode
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function ItemView({
  proposal,
  routineTitle,
  createdAt,
  onChange,
  onOpen,
  readOnly,
  avatar,
  headerActions
}: ItemViewProps): React.JSX.Element {
  const editable = !readOnly && proposal.kind === 'proposal'
  const status = statusIcons[proposal.status]
  const StatusIcon = status.icon

  return (
    <article aria-label={proposal.title} className="flex gap-2.5 px-4 py-2">
      <div className="shrink-0 pt-0.5">
        {avatar ?? (
          <div
            aria-hidden
            className="flex size-8 items-center justify-center rounded-md bg-info-tint text-sm font-bold text-info"
          >
            {routineTitle.charAt(0).toUpperCase()}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <header className="flex items-baseline gap-1.5">
          <span className="text-base font-bold">{routineTitle}</span>
          <span className="rounded-sm bg-muted px-1 text-2xs font-medium text-muted-foreground">
            ROUTINE
          </span>
          <time dateTime={createdAt} className="text-xs text-muted-foreground">
            {formatTime(createdAt)}
          </time>
          {headerActions && <div className="ml-auto self-center">{headerActions}</div>}
        </header>
        <h2 className="flex items-center gap-1.5 text-base font-bold">
          <StatusIcon
            aria-label={status.label}
            className={cn('size-4 shrink-0', status.className)}
          />
          {proposal.title}
        </h2>
        {proposal.summary && <MarkdownPreview text={proposal.summary} onOpen={onOpen} />}
        <div className="space-y-3 pt-1">
          {proposal.blocks.map((block) => (
            <BlockView
              key={block.id}
              block={block}
              readOnly={!editable}
              onChange={(b) => onChange(updateBlock(proposal, b))}
              onOpen={onOpen}
            />
          ))}
        </div>
      </div>
    </article>
  )
}
