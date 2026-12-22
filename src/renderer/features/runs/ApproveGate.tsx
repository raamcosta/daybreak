import { useState } from 'react'
import { CircleAlert, CircleCheck, CircleX, FilePen, Info } from 'lucide-react'
import type { Thing } from '@shared/pipeline'
import { Button } from '@renderer/components/ui/button'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { BlockView, MarkdownPreview, updateBlock } from '@renderer/features/blocks'
import { openTarget } from '@renderer/lib/openTarget'
import { cn } from '@renderer/lib/utils'

const statusIcons: Record<
  Thing['status'],
  { icon: typeof Info; className: string; label: string }
> = {
  info: { icon: Info, className: 'text-info', label: 'Info' },
  success: { icon: CircleCheck, className: 'text-success', label: 'Success' },
  warning: { icon: CircleAlert, className: 'text-warning', label: 'Warning' },
  error: { icon: CircleX, className: 'text-error', label: 'Error' }
}

export interface ApproveGateProps {
  things: Thing[]
  /** True when approving nothing goes on to the report. */
  reportNext: boolean
  onApprove: (things: Thing[]) => void
  busy?: boolean
}

function approveLabel(checked: number, total: number, reportNext: boolean): string {
  if (checked === 0) return reportNext ? 'Approve none, go to report' : 'Approve none'
  if (checked === total && total > 1) return `Approve all ${total}`
  return checked === 1 ? 'Approve 1 selected' : `Approve ${checked} selected`
}

/**
 * The things a step wants to do, each with a check box and its blocks to edit.
 * Only the checked things go on, with my edits. Render it with a `key` per
 * gate, so edits never leak between gates.
 */
export function ApproveGate({
  things,
  reportNext,
  onApprove,
  busy
}: ApproveGateProps): React.JSX.Element {
  const [drafts, setDrafts] = useState(things)
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(things.map((t) => t.id))
  )

  const toggle = (id: string, on: boolean): void =>
    setChecked((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const update = (thing: Thing): void =>
    setDrafts((current) => current.map((t) => (t.id === thing.id ? thing : t)))
  const chosen = drafts.filter((t) => checked.has(t.id))

  return (
    <section aria-label="Approve" className="space-y-2">
      {drafts.length === 0 ? (
        <p className="text-sm text-muted-foreground">The step found nothing to approve.</p>
      ) : (
        <ul className="space-y-2">
          {drafts.map((thing) => (
            <ThingCard
              key={thing.id}
              thing={thing}
              checked={checked.has(thing.id)}
              onCheck={(on) => toggle(thing.id, on)}
              onChange={update}
            />
          ))}
        </ul>
      )}
      <div className="sticky bottom-0 flex items-center gap-1.5 border-t bg-background py-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {chosen.length} of {drafts.length} selected
        </span>
        <Button onClick={() => onApprove(chosen)} disabled={busy}>
          {approveLabel(chosen.length, drafts.length, reportNext)}
        </Button>
      </div>
    </section>
  )
}

function ThingCard({
  thing,
  checked,
  onCheck,
  onChange
}: {
  thing: Thing
  checked: boolean
  onCheck: (on: boolean) => void
  onChange: (thing: Thing) => void
}): React.JSX.Element {
  const id = `thing-${thing.id}`
  return (
    <li
      aria-label={thing.title}
      className={cn('space-y-2 rounded-lg border bg-card p-3', !checked && 'opacity-60')}
    >
      <div className="flex items-start gap-2">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(state) => onCheck(state === true)}
          className="mt-0.5"
        />
        <ThingHeader thing={thing} labelFor={id} />
      </div>
      <ThingBlocks thing={thing} onChange={onChange} />
    </li>
  )
}

export function ThingHeader({
  thing,
  labelFor
}: {
  thing: Thing
  labelFor?: string
}): React.JSX.Element {
  const status = statusIcons[thing.status]
  const StatusIcon = status.icon
  const title = (
    <>
      <StatusIcon aria-label={status.label} className={cn('size-4 shrink-0', status.className)} />
      {thing.title}
    </>
  )
  const titleClass = 'flex items-center gap-1.5 text-base font-bold'
  return (
    <div className="min-w-0 flex-1 space-y-0.5">
      {labelFor ? (
        <label htmlFor={labelFor} className={titleClass}>
          {title}
        </label>
      ) : (
        <p className={titleClass}>{title}</p>
      )}
      {thing.summary && (
        <MarkdownPreview
          text={thing.summary}
          onOpen={openTarget}
          className="text-sm text-muted-foreground"
        />
      )}
      {thing.apply && (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <FilePen className="size-3.5" />
          Changes <code className="rounded-sm bg-muted px-1 font-mono">{thing.apply.file}</code>
        </p>
      )}
    </div>
  )
}

/** A thing's blocks, with the block editors. No `onChange`: read-only. */
export function ThingBlocks({
  thing,
  onChange
}: {
  thing: Thing
  onChange?: (thing: Thing) => void
}): React.JSX.Element | null {
  if (thing.blocks.length === 0) return null
  return (
    <div className="space-y-3 pl-6">
      {thing.blocks.map((block) => (
        <BlockView
          key={block.id}
          block={block}
          readOnly={!onChange}
          onChange={(b) => onChange?.(updateBlock(thing, b))}
          onOpen={openTarget}
        />
      ))}
    </div>
  )
}

/** What I approved at a gate I already passed. */
export function ApprovedThings({ things }: { things: Thing[] }): React.JSX.Element {
  if (things.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing approved.</p>
  }
  return (
    <ul className="space-y-2">
      {things.map((thing) => (
        <li key={thing.id} aria-label={thing.title} className="space-y-2 rounded-lg border p-3">
          <ThingHeader thing={thing} />
          <ThingBlocks thing={thing} />
        </li>
      ))}
    </ul>
  )
}
