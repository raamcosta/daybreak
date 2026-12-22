import { useEffect, useState } from 'react'
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleMinus,
  CircleX,
  Hand,
  LoaderCircle,
  Recycle,
  SquareTerminal,
  X
} from 'lucide-react'
import type { Run, Step, StepState } from '@shared/pipeline'
import { Button } from '@renderer/components/ui/button'
import { MarkdownPreview } from '@renderer/features/blocks'
import { errorMessage } from '@renderer/lib/errors'
import { openStepInTerminal, openTarget } from '@renderer/lib/openTarget'
import { cn } from '@renderer/lib/utils'
import { stepColumns, stepState, stepStateLabels, stepTitle } from './runModel'

const stateIcons: Record<StepState, { icon: typeof Circle; className: string }> = {
  pending: { icon: Circle, className: 'text-muted-foreground' },
  running: { icon: LoaderCircle, className: 'animate-spin text-info' },
  reused: { icon: Recycle, className: 'text-success' },
  waiting: { icon: Hand, className: 'text-warning' },
  done: { icon: CircleCheck, className: 'text-success' },
  failed: { icon: CircleX, className: 'text-error' },
  skipped: { icon: CircleMinus, className: 'text-muted-foreground' }
}

/** Every step of a run in one compact line; a click shows the step's output under it. */
export function StepBar({ run }: { run: Run }): React.JSX.Element {
  const [open, setOpen] = useState<string>()
  const columns = stepColumns(run)
  const openStep = open ? run.steps.find((s) => s.id === open) : undefined

  return (
    <div className="space-y-2">
      <ol aria-label="Steps" className="flex flex-wrap items-center gap-1">
        {columns.map((column, index) => (
          <li key={column.map((s) => s.id).join('+')} className="flex items-center gap-1">
            {index > 0 && <ChevronRight aria-hidden className="size-3 text-muted-foreground" />}
            {column.length > 1 ? (
              <div
                role="group"
                aria-label="At the same time"
                className="flex flex-col gap-0.5 rounded-md border border-dashed p-0.5"
              >
                {column.map((step) => (
                  <StepChip
                    key={step.id}
                    run={run}
                    step={step}
                    selected={open === step.id}
                    onClick={() => setOpen(open === step.id ? undefined : step.id)}
                  />
                ))}
              </div>
            ) : (
              <StepChip
                run={run}
                step={column[0]}
                selected={open === column[0].id}
                onClick={() => setOpen(open === column[0].id ? undefined : column[0].id)}
              />
            )}
          </li>
        ))}
      </ol>
      {openStep && (
        <StepOutput
          key={openStep.id}
          run={run}
          step={openStep}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
  )
}

function StepChip({
  run,
  step,
  selected,
  onClick
}: {
  run: Run
  step: Step
  selected: boolean
  onClick: () => void
}): React.JSX.Element {
  const state = stepState(run, step.id)
  const { icon: Icon, className } = stateIcons[state]
  return (
    <button
      type="button"
      aria-label={`${stepTitle(step)}: ${stepStateLabels[state]}`}
      aria-pressed={selected}
      title={stepStateLabels[state]}
      onClick={onClick}
      className={cn(
        'flex h-6 items-center gap-1 rounded-md px-1.5 text-xs outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
        selected && 'bg-selected hover:bg-selected',
        state === 'skipped' && 'text-muted-foreground line-through',
        state === 'pending' && 'text-muted-foreground'
      )}
    >
      <Icon aria-hidden className={cn('size-3.5 shrink-0', className)} />
      <span className="max-w-40 truncate">{stepTitle(step)}</span>
    </button>
  )
}

function StepOutput({
  run,
  step,
  onClose
}: {
  run: Run
  step: Step
  onClose: () => void
}): React.JSX.Element {
  const [text, setText] = useState<string | null>()
  const [error, setError] = useState<string>()
  const { ref } = run
  const state = stepState(run, step.id)

  // Loads again when the step changes state, so a finished step shows its new output.
  useEffect(() => {
    let current = true
    window.daybreak.invoke('pipeline:stepOutput', { ref, stepId: step.id }).then(
      (output) => current && setText(output),
      (e: unknown) => current && setError(errorMessage(e))
    )
    return () => {
      current = false
    }
  }, [ref, step.id, state])

  return (
    <section
      aria-label={`Step output: ${stepTitle(step)}`}
      className="rounded-lg border bg-card px-3 py-2"
    >
      <header className="mb-1 flex items-center gap-1.5">
        <h3 className="text-xs font-semibold">Output of {stepTitle(step)}</h3>
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          onClick={() => openStepInTerminal(ref, step.id)}
        >
          <SquareTerminal />
          Open in terminal
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Close the output" onClick={onClose}>
          <X />
        </Button>
      </header>
      {error ? (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      ) : text === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : text === null || text.trim() === '' ? (
        <p className="text-sm text-muted-foreground">This step has no output.</p>
      ) : (
        <div className="max-h-80 overflow-y-auto">
          <MarkdownPreview text={text} onOpen={openTarget} />
        </div>
      )}
    </section>
  )
}
