import { useEffect, useId, useRef } from 'react'
import { ArrowLeft, CircleX, Pencil, Plus, type LucideIcon } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { ScrollArea } from '@renderer/components/ui/scroll-area'
import { EntryIcon } from '@renderer/components/EntryIcon'

/** Which icon a card or a detail view shows: the entry's own, or its kind's default. */
export interface EntryIconRef {
  kind: 'routine' | 'source'
  name?: string
}

/*
 * The pieces the Routines and Sources tabs are built from: a grid of cards and
 * a detail view for one entry. Both tabs use them, so they stay alike.
 */

/** The bar above the grid: how many there are, and the button that makes a new one. */
export function OverviewToolbar({
  count,
  newLabel,
  onNew
}: {
  /** E.g. "2 routines". Unset while loading. */
  count?: string
  newLabel: string
  onNew: () => void
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
      <Button size="sm" className="ml-auto" onClick={onNew}>
        <Plus />
        {newLabel}
      </Button>
    </div>
  )
}

export function CardGrid({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <ul aria-label={label} className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
      {children}
    </ul>
  )
}

/** One entry in the grid. A click (or Enter) opens its detail view. */
export function EntryCard({
  icon,
  title,
  badges,
  description,
  facts,
  onOpen,
  cardRef
}: {
  icon: EntryIconRef
  title: string
  badges?: React.ReactNode
  description: string
  /** One or two short lines at the bottom of the card. */
  facts: React.ReactNode[]
  onOpen: () => void
  cardRef: (element: HTMLButtonElement | null) => void
}): React.JSX.Element {
  const titleId = useId()
  const factsId = useId()
  return (
    <li>
      <button
        ref={cardRef}
        type="button"
        aria-labelledby={titleId}
        aria-describedby={factsId}
        onClick={onOpen}
        className="flex aspect-[4/3] w-full flex-col gap-1.5 overflow-hidden rounded-lg border bg-card p-3 text-left transition-colors outline-none hover:border-muted-foreground/50 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <EntryIcon {...icon} className="size-4 shrink-0 text-muted-foreground" />
          <span id={titleId} className="min-w-0 truncate text-base font-bold">
            {title}
          </span>
        </span>
        {badges && <span className="flex flex-wrap gap-1">{badges}</span>}
        <span className="line-clamp-3 text-sm text-muted-foreground">{description}</span>
        <span id={factsId} className="mt-auto flex flex-col gap-0.5 text-xs">
          {facts.map((fact, index) => (
            <span key={index} className="truncate">
              {fact}
            </span>
          ))}
        </span>
      </button>
    </li>
  )
}

/** An entry whose file can't be read: its error, and Edit to fix it in the builder. */
export function ErrorCard({
  id,
  error,
  onEdit
}: {
  id: string
  error: string
  onEdit: () => void
}): React.JSX.Element {
  return (
    <li>
      <section
        aria-label={`${id} can't be read`}
        className="flex aspect-[4/3] flex-col gap-1.5 overflow-hidden rounded-lg border border-error/30 bg-error-tint p-3"
      >
        <h2 className="flex items-center gap-1.5 text-base font-bold">
          <CircleX className="size-4 shrink-0 text-error" />
          <span className="truncate">{id}</span>
        </h2>
        <p className="line-clamp-4 font-mono text-xs break-words whitespace-pre-wrap select-text">
          {error}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-auto self-start"
          aria-label={`Edit ${id}`}
          onClick={onEdit}
        >
          <Pencil />
          Edit
        </Button>
      </section>
    </li>
  )
}

/**
 * One entry in full. Back (or Escape) goes back to the grid. The Back button
 * takes the focus, so the keyboard starts at the top of the new view.
 */
export function DetailView({
  icon,
  title,
  backLabel,
  badges,
  actions,
  onBack,
  children
}: {
  icon: EntryIconRef
  title: string
  /** E.g. "Back to routines". */
  backLabel: string
  badges?: React.ReactNode
  actions: React.ReactNode
  onBack: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => back.current?.focus(), [])
  return (
    <section
      aria-label={title}
      className="flex h-full flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        onBack()
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-4 py-2">
        <Button ref={back} variant="ghost" size="sm" aria-label={backLabel} onClick={onBack}>
          <ArrowLeft />
          Back
        </Button>
        <EntryIcon {...icon} className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="text-base font-bold">{title}</h2>
        {badges}
        <div className="ml-auto flex gap-1.5">{actions}</div>
      </header>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 p-4">{children}</div>
      </ScrollArea>
    </section>
  )
}

/** A titled box inside a detail view, e.g. the steps or the latest output. */
export function DetailPanel({
  title,
  extra,
  children
}: {
  title: string
  /** Shown in the panel's header, after the title. */
  extra?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border">
      <header className="flex items-center gap-1.5 border-b bg-surface px-3 py-1.5">
        <span className="text-sm font-semibold">{title}</span>
        {extra}
      </header>
      <div className="px-3 py-2">{children}</div>
    </section>
  )
}

/** The look of an empty screen: an icon, a line or two, and one button. */
export function EmptyState({
  icon: Icon,
  title,
  text,
  action,
  onAction
}: {
  icon: LucideIcon
  title: string
  text: string
  action: string
  onAction: () => void
}): React.JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="flex size-10 items-center justify-center rounded-lg bg-info-tint text-info">
        <Icon className="size-5" />
      </div>
      <div className="space-y-1">
        <p className="text-base font-semibold">{title}</p>
        <p className="max-w-72 text-sm text-muted-foreground">{text}</p>
      </div>
      <Button onClick={onAction}>
        <Plus />
        {action}
      </Button>
    </div>
  )
}
