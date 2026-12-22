import { useCallback, useEffect, useState } from 'react'
import { CircleX, LoaderCircle, RotateCcw, SquareTerminal, X } from 'lucide-react'
import type { Run, RunFile, RunRef, Step, Thing } from '@shared/pipeline'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { ScrollArea } from '@renderer/components/ui/scroll-area'
import { useNavigate } from '@renderer/app/navigation'
import { errorMessage } from '@renderer/lib/errors'
import { focusStepTab } from '@renderer/lib/openTarget'
import { useRoutineIcon } from '@renderer/lib/routineIcons'
import { ApprovedThings, ApproveGate } from './ApproveGate'
import { ReportView } from './ReportView'
import {
  failedStep,
  formatWhen,
  reportAfter,
  runKey,
  runningSteps,
  runStateLabels,
  runStateVariants,
  stepTitle,
  waitingSteps
} from './runModel'
import { StepBar } from './StepBar'

export interface RunPaneProps {
  runRef: RunRef
  /** The step to show first, e.g. the gate of the row I clicked. Unset: the first that waits. */
  stepId?: string
  /** History shows runs as they were: no buttons that change them. */
  readOnly?: boolean
  /** More buttons for the header, e.g. History's "Retro". */
  actions?: React.ReactNode
  onClose: () => void
  now?: () => Date
}

/**
 * One run: its step bar, then what it needs from me (a gate, the report, or
 * a failed step to retry). Render it with `key={runKey(runRef)}` so edits at
 * a gate never leak between runs.
 */
export function RunPane({
  runRef,
  stepId,
  readOnly,
  actions,
  onClose,
  now = () => new Date()
}: RunPaneProps): React.JSX.Element {
  const [run, setRun] = useState<Run | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const routineIcon = useRoutineIcon(runRef.routineId)

  const load = useCallback(
    (): Promise<void> =>
      window.daybreak
        .invoke('pipeline:get', runRef)
        .then(setRun, (e: unknown) => setError(errorMessage(e))),
    [runRef]
  )

  useEffect(() => {
    const key = runKey(runRef)
    const off = window.daybreak.on('pipeline:changed', ({ refs }) => {
      if (refs.length === 0 || refs.some((r) => runKey(r) === key)) void load()
    })
    void load()
    return off
  }, [runRef, load])

  const act = async (call: () => Promise<RunFile>, close = false): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const file = await call()
      if (close) {
        onClose()
        return
      }
      setRun((current) => current && { ...current, file })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const waiting = run ? waitingSteps(run) : []
  const focus = waiting.find((s) => s.id === stepId) ?? waiting[0]
  const failure = run ? failedStep(run) : undefined
  const state = run?.file.state
  const canDismiss = !readOnly && (state === 'waiting' || state === 'failed')
  const reportFocused = !readOnly && focus?.type === 'report'

  return (
    <section aria-label="Run" className="flex h-full min-w-0 flex-col">
      <header className="flex h-10 shrink-0 items-center gap-1.5 border-b px-3">
        <EntryIcon
          kind="routine"
          name={routineIcon}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="truncate text-sm font-semibold">
          {run?.routineTitle ?? runRef.routineId}
        </span>
        {run && (
          <time dateTime={run.file.startedAt} className="shrink-0 text-xs text-muted-foreground">
            {formatWhen(run.file.startedAt, now())}
          </time>
        )}
        {state && <Badge variant={runStateVariants[state]}>{runStateLabels[state]}</Badge>}
        <div className="ml-auto flex items-center gap-1">
          {canDismiss && !reportFocused && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void act(() => window.daybreak.invoke('pipeline:dismiss', runRef), true)
              }
            >
              Dismiss
            </Button>
          )}
          {actions}
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
            <X />
          </Button>
        </div>
      </header>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 px-4 pt-3">
          {run === undefined && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
          {run === null && <p className="text-sm text-muted-foreground">This run is gone.</p>}
          {error && (
            <p role="alert" className="flex items-start gap-1.5 text-sm text-error">
              <CircleX className="mt-0.5 size-3.5 shrink-0" />
              {error}
            </p>
          )}
          {run && (
            <>
              <StepBar run={run} />
              <CoveredDays file={run.file} />
              {!readOnly && <RunningSteps run={run} />}
              {failure && (
                <FailedStep
                  step={failure.step}
                  error={failure.error}
                  busy={busy}
                  onRetry={
                    readOnly
                      ? undefined
                      : () =>
                          void act(() =>
                            window.daybreak.invoke('pipeline:retryFrom', {
                              ref: runRef,
                              stepId: failure.step.id
                            })
                          )
                  }
                />
              )}
              {!readOnly && focus?.type === 'human' && (
                <Gate
                  run={run}
                  step={focus}
                  busy={busy}
                  onApprove={(things) =>
                    void act(() =>
                      window.daybreak.invoke('pipeline:approve', {
                        ref: runRef,
                        stepId: focus.id,
                        things
                      })
                    )
                  }
                />
              )}
              {(readOnly || state === 'done' || state === 'dismissed') && <PassedGates run={run} />}
              {run.report && (
                <div className="space-y-1.5 pb-4">
                  {!reportFocused && <h3 className="text-base font-bold">Report</h3>}
                  <ReportView
                    key={runKey(runRef)}
                    report={run.report}
                    feedback={run.feedback}
                    readOnly={!reportFocused}
                    busy={busy}
                    onDone={(feedback) =>
                      void act(
                        () => window.daybreak.invoke('pipeline:done', { ref: runRef, feedback }),
                        true
                      )
                    }
                    onDismiss={() =>
                      void act(() => window.daybreak.invoke('pipeline:dismiss', runRef), true)
                    }
                  />
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>
    </section>
  )
}

function Gate({
  run,
  step,
  busy,
  onApprove
}: {
  run: Run
  step: Step
  busy: boolean
  onApprove: (things: Thing[]) => void
}): React.JSX.Element {
  // `things` belongs to `waitingStepId` alone; another waiting gate has to wait its turn.
  if (run.waitingStepId !== step.id || !run.things) {
    return (
      <p className="text-sm text-muted-foreground">
        {stepTitle(step)} waits for you, but its things are not loaded yet.
      </p>
    )
  }
  return (
    <ApproveGate
      key={`${runKey(run.ref)}/${step.id}`}
      things={run.things.things}
      reportNext={reportAfter(run, step.id)}
      busy={busy}
      onApprove={onApprove}
    />
  )
}

function RunningSteps({ run }: { run: Run }): React.JSX.Element | null {
  const steps = runningSteps(run)
  if (steps.length === 0) return null
  return (
    <div className="space-y-1">
      {steps.map((step) => {
        const session = run.file.steps[step.id]?.interactive
        return (
          <div
            key={step.id}
            role="status"
            className="flex items-center gap-1.5 rounded-md bg-info-tint px-2.5 py-1.5 text-sm text-info"
          >
            <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
            <span className="min-w-0 truncate">
              {session
                ? `${stepTitle(step)}: running in herdr tab '${session.tabLabel}'`
                : `Running ${stepTitle(step)}…`}
            </span>
            {session && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() => focusStepTab(run.ref, step.id)}
              >
                <SquareTerminal />
                Go to the tab
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function FailedStep({
  step,
  error,
  busy,
  onRetry
}: {
  step: Step
  error?: string
  busy: boolean
  onRetry?: () => void
}): React.JSX.Element {
  return (
    <section
      aria-label={`${stepTitle(step)} failed`}
      className="space-y-1.5 rounded-lg border border-error/30 bg-error-tint px-3 py-2"
    >
      <p className="flex items-center gap-1.5 text-base font-bold">
        <CircleX className="size-4 shrink-0 text-error" />
        {stepTitle(step)} failed
      </p>
      {error && (
        <p className="font-mono text-xs break-words whitespace-pre-wrap select-text">{error}</p>
      )}
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} disabled={busy}>
          <RotateCcw />
          Retry from this step
        </Button>
      )}
    </section>
  )
}

function PassedGates({ run }: { run: Run }): React.JSX.Element | null {
  const gates = run.steps.filter((s) => s.type === 'human' && run.approved?.[s.id])
  if (gates.length === 0) return null
  return (
    <>
      {gates.map((gate) => (
        <section
          key={gate.id}
          aria-label={`Approved at ${stepTitle(gate)}`}
          className="space-y-1.5"
        >
          <h3 className="text-base font-bold">Approved at {stepTitle(gate)}</h3>
          <ApprovedThings things={run.approved?.[gate.id]?.things ?? []} />
        </section>
      ))}
    </>
  )
}

/** Which days the run's sources collected, and the run that replaced it. */
function CoveredDays({ file }: { file: RunFile }): React.JSX.Element | null {
  const navigate = useNavigate()
  const newer = file.replacedBy
  if (!file.covers && !newer) return null
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      {file.covers && <p>Covers {file.covers.map(dayName).join(', ')}.</p>}
      {newer && (
        <p>
          A newer run covers these days too, so it replaced this one.{' '}
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0"
            onClick={() => navigate({ id: 'today', routineId: newer.routineId, run: newer })}
          >
            Open the newer run
          </Button>
        </p>
      )}
    </div>
  )
}

/** "Mon 30 Nov". */
function dayName(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  })
}
