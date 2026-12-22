import { useMemo, useState } from 'react'
import { Database, FileText, Plus, SquareTerminal, Sparkles, UserCheck, X } from 'lucide-react'
import type { SourceEntry } from '@shared/builder'
import type { RoutineDefinition } from '@shared/pipeline'
import { cn } from '@renderer/lib/utils'
import {
  ADD,
  formFromDefinition,
  type FormStep,
  type RoutineForm,
  type StepType
} from './routineForm'

type NodeType = StepType | 'report'

const LOOK: Record<NodeType, { icon: typeof Database; tile: string }> = {
  source: { icon: Database, tile: 'bg-info-tint text-info' },
  agent: { icon: Sparkles, tile: 'bg-agent-tint text-agent' },
  script: { icon: SquareTerminal, tile: 'bg-muted text-muted-foreground' },
  human: { icon: UserCheck, tile: 'bg-warning-tint text-warning' },
  report: { icon: FileText, tile: 'bg-success-tint text-success' }
}

export interface StepGraphProps {
  form: RoutineForm
  sources: SourceEntry[]
  /** The key of the step whose fields show, or the report's key. */
  selected: string
  onSelect: (key: string) => void
  /** Adds a step of this type at entry `at`. */
  onAdd: (at: number, type: StepType) => void
}

/**
 * The routine's steps from top to bottom, as the run goes. Steps that run at
 * the same time sit side by side in a dashed box. The steps that the
 * selected step reads are marked, because a wrong input is easy to miss.
 */
export function StepGraph({
  form,
  sources,
  selected,
  onSelect,
  onAdd
}: StepGraphProps): React.JSX.Element {
  // The gap whose + is open, by the entry index a new step goes to. A routine
  // with no steps starts with it open: a lone faint + is easy to miss.
  const [adding, setAdding] = useState(() =>
    form.entries.length === 0 ? { at: 0, focus: false } : undefined
  )
  const reads = new Set(
    form.entries.flatMap((entry) => entry.steps).find((step) => step.key === selected)?.inputs ?? []
  )
  const node = (key: string, type: NodeType, name: string, detail: string): React.JSX.Element => (
    <GraphNode
      key={key}
      type={type}
      name={name}
      detail={detail}
      selected={key === selected}
      read={reads.has(key)}
      onClick={() => onSelect(key)}
    />
  )
  const gap = (at: number, before: string): React.JSX.Element => (
    <Gap
      before={before}
      open={adding?.at === at}
      focus={adding?.focus ?? false}
      onOpen={() => setAdding({ at, focus: true })}
      onClose={() => setAdding(undefined)}
      onAdd={(type) => {
        setAdding(undefined)
        onAdd(at, type)
      }}
    />
  )

  return (
    <GraphRows form={form} className="group/graph" node={node} sources={sources} between={gap} />
  )
}

export interface ReadOnlyStepGraphProps {
  routineId: string
  definition: RoutineDefinition
  sources: SourceEntry[]
}

/** The same graph as in the builder, to look at only: no + and nothing to select. */
export function ReadOnlyStepGraph({
  routineId,
  definition,
  sources
}: ReadOnlyStepGraphProps): React.JSX.Element {
  const form = useMemo(() => formFromDefinition(routineId, definition), [routineId, definition])
  return (
    <GraphRows
      form={form}
      sources={sources}
      node={(key, type, name, detail) => (
        <GraphNode
          key={key}
          type={type}
          name={name}
          detail={detail}
          selected={false}
          read={false}
        />
      )}
      between={() => <Line />}
    />
  )
}

/** The rows of the graph, top to bottom, with `between` drawn above every row but the first. */
function GraphRows({
  form,
  sources,
  className,
  node,
  between
}: {
  form: RoutineForm
  sources: SourceEntry[]
  className?: string
  node: (key: string, type: NodeType, name: string, detail: string) => React.JSX.Element
  between: (at: number, before: string) => React.JSX.Element
}): React.JSX.Element {
  return (
    <ol aria-label="Step graph" className={cn('flex flex-col items-stretch', className)}>
      {form.entries.map((entry, index) => (
        <li key={entry.key} className="flex flex-col items-stretch">
          {index > 0 && between(index, entry.steps.map(stepName).join(', '))}
          {entry.steps.length > 1 ? (
            <div
              role="group"
              aria-label={`Run at the same time: ${entry.steps.map(stepName).join(', ')}`}
              className="flex flex-col gap-1.5 rounded-lg border border-dashed border-info/50 p-1.5"
            >
              {entry.steps.map((step) =>
                node(step.key, step.type, stepName(step), stepDetail(step, sources))
              )}
            </div>
          ) : (
            node(
              entry.steps[0].key,
              entry.steps[0].type,
              stepName(entry.steps[0]),
              stepDetail(entry.steps[0], sources)
            )
          )}
        </li>
      ))}
      <li className="flex flex-col items-stretch">
        {between(form.entries.length, form.report.id)}
        {node(form.report.key, 'report', form.report.id, 'Sums up the run')}
      </li>
    </ol>
  )
}

function GraphNode({
  type,
  name,
  detail,
  selected,
  read,
  onClick
}: {
  type: NodeType
  name: string
  detail: string
  selected: boolean
  read: boolean
  /** Unset: the node is only to look at. */
  onClick?: () => void
}): React.JSX.Element {
  const { icon: Icon, tile } = LOOK[type]
  const className = cn(
    'flex w-full min-w-0 items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-left',
    onClick && 'transition-colors hover:border-muted-foreground/50',
    selected && 'border-primary ring-2 ring-info-tint hover:border-primary',
    read && !selected && 'border-info/60 border-dashed'
  )
  const content = (
    <>
      <span className={cn('grid size-6 shrink-0 place-items-center rounded-md', tile)}>
        <Icon className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-mono text-sm font-semibold">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      {read && !selected && (
        <span className="ml-auto shrink-0 text-2xs font-medium text-info">read</span>
      )}
    </>
  )
  if (!onClick) return <div className={className}>{content}</div>
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={name}
      aria-description={read ? `${detail}. The selected step reads it.` : detail}
      onClick={onClick}
      className={className}
    >
      {content}
    </button>
  )
}

/** The plain line between two rows. */
function Line({ children }: { children?: React.ReactNode }): React.JSX.Element {
  return (
    <div className="relative flex h-6 justify-center">
      <span aria-hidden className="h-full w-px bg-input" />
      {children}
    </div>
  )
}

/** The line between two rows, with a + that adds a step there. */
function Gap({
  before,
  open,
  focus,
  onOpen,
  onClose,
  onAdd
}: {
  before: string
  open: boolean
  /** Opened by a click, so the first choice takes the focus. */
  focus: boolean
  onOpen: () => void
  onClose: () => void
  onAdd: (type: StepType) => void
}): React.JSX.Element {
  if (open) {
    return (
      <div
        role="group"
        aria-label={`Add a step before ${before}`}
        className="my-1 flex flex-wrap items-center justify-center gap-1 rounded-md border border-dashed bg-card p-1"
        onKeyDown={(event) => event.key === 'Escape' && onClose()}
      >
        {ADD.map(({ type, label }) => {
          const Icon = LOOK[type].icon
          return (
            <button
              key={type}
              type="button"
              // The keyboard goes on from the + to the first choice.
              autoFocus={focus && type === ADD[0].type}
              onClick={() => onAdd(type)}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <Icon className="size-3" />
              {label}
            </button>
          )
        })}
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-hover"
        >
          <X className="size-3" />
        </button>
      </div>
    )
  }
  return (
    <Line>
      <button
        type="button"
        aria-label={`Add a step before ${before}`}
        title="Add a step here"
        onClick={onOpen}
        className="absolute top-1/2 left-1/2 grid size-5 -translate-1/2 place-items-center rounded-full border border-dashed border-input bg-background text-muted-foreground opacity-60 transition-opacity group-hover/graph:opacity-100 hover:border-solid hover:border-primary hover:text-primary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <Plus className="size-3" />
      </button>
    </Line>
  )
}

function stepName(step: FormStep): string {
  return step.id || 'new step'
}

/** One short line under the name: what kind of step it is, in a few words. */
function stepDetail(step: FormStep, sources: SourceEntry[]): string {
  switch (step.type) {
    case 'source': {
      if (step.sources.length === 0) return 'No sources yet'
      if (step.sources.length > 1) return `${step.sources.length} sources`
      const source = sources.find((s) => s.id === step.sources[0])
      return source?.definition.title ?? step.sources[0]
    }
    case 'agent':
      return [
        step.model || 'Agent',
        step.write && 'can write',
        step.mode === 'interactive' && 'interactive'
      ]
        .filter(Boolean)
        .join(' · ')
    case 'script':
      return step.run || 'Script'
    case 'human':
      return 'Waits for you'
  }
}
