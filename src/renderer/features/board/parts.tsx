import type { ReactNode } from 'react'
import { Tag, type LucideIcon } from 'lucide-react'
import { LABEL_NAMES, type CardLabel, type LinkTone, type Topic } from '@shared/board'
import { cn } from '@renderer/lib/utils'
import { taskColour } from './boardModel'

export type ChipTone = LinkTone | 'info' | 'warning' | 'new' | 'label'

const TONES: Record<ChipTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  ok: 'bg-success-tint text-success',
  bad: 'bg-error-tint text-error',
  agent: 'bg-agent-tint text-agent',
  info: 'bg-info-tint text-info',
  warning: 'bg-warning-tint text-warning',
  new: 'bg-primary font-semibold text-primary-foreground',
  label: 'border border-border bg-transparent text-foreground/75'
}

/** A small tag on a card, e.g. "PR #330" or "CI passing". */
export function Chip({
  tone = 'neutral',
  mono = false,
  icon: Icon,
  title,
  className,
  children
}: {
  tone?: ChipTone
  mono?: boolean
  icon?: LucideIcon
  title?: string
  className?: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm px-1.5 text-[10.5px] leading-4 whitespace-nowrap',
        mono && 'font-mono text-2xs',
        TONES[tone],
        className
      )}
    >
      {Icon && <Icon className="size-2.5 shrink-0" />}
      <span className="truncate">{children}</span>
    </span>
  )
}

/** The turning circle of an agent at work. */
export function Spinner(): React.JSX.Element {
  return (
    <span
      aria-hidden
      // In steps: a smooth turn redraws the window on every frame, for as long as an agent works.
      className="size-2.5 shrink-0 animate-spin [animation-timing-function:steps(12)] rounded-full border-[1.5px] border-agent-tint border-t-agent"
    />
  )
}

/** The card's label, e.g. "Code review". */
export function LabelChip({ label }: { label: CardLabel }): React.JSX.Element {
  return (
    <Chip tone="label" icon={Tag} title={`Label: ${LABEL_NAMES[label]}`}>
      {LABEL_NAMES[label]}
    </Chip>
  )
}

/** The card's topic, with its colour. With `onClick`, a click shows only that topic. */
export function TopicChip({
  topic,
  onClick
}: {
  topic: Topic
  onClick?: () => void
}): React.JSX.Element {
  const dot = (
    <i
      aria-hidden
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: taskColour(topic.colour) }}
    />
  )
  const name = topic.closedAt === null ? topic.name : `${topic.name} (closed)`
  const style =
    'inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm bg-muted px-1.5 text-[10.5px] leading-4 whitespace-nowrap text-foreground/80'
  if (!onClick) {
    return (
      <span title={`Topic: ${name}`} className={style}>
        {dot}
        <span className="truncate">{name}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      title={`Topic: ${name}. Click to show only this topic`}
      aria-label={`Topic: ${name}. Show only this topic`}
      className={cn(
        style,
        'outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring'
      )}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {dot}
      <span className="truncate">{name}</span>
    </button>
  )
}

/** One item of a dropdown or context menu on the Board. */
export const MENU_ITEM =
  'flex cursor-default items-center gap-2 rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover'
