import {
  RETRO_APPROVE_STEP_ID,
  RETRO_STEP_ID,
  type Run,
  type RunRef,
  type RunState,
  type Step,
  type StepState
} from '@shared/pipeline'
import { plainText } from '@renderer/lib/plainText'

export function runKey(ref: RunRef): string {
  return `${ref.date}/${ref.routineId}/${ref.runId}`
}

export function sameRun(a: RunRef | undefined, b: RunRef | undefined): boolean {
  return !!a && !!b && runKey(a) === runKey(b)
}

export function stepState(run: Run, stepId: string): StepState {
  return run.file.steps[stepId]?.state ?? 'pending'
}

export function stepTitle(step: Step): string {
  if (step.id === RETRO_STEP_ID) return 'Retro'
  if (step.id === RETRO_APPROVE_STEP_ID) return 'Retro proposals'
  if (step.type === 'report') return 'Report'
  return step.id
}

export function isRetroGate(step: Step): boolean {
  return step.id === RETRO_APPROVE_STEP_ID
}

/**
 * The step bar's columns, in order. A column with more than one step is a
 * parallel group: its steps ran at the same time.
 */
export function stepColumns(run: Run): Step[][] {
  const groupOf = new Map<string, number>()
  run.parallel?.forEach((ids, index) => ids.forEach((id) => groupOf.set(id, index)))
  const columns: Step[][] = []
  let lastGroup: number | undefined
  for (const step of run.steps) {
    const group = groupOf.get(step.id)
    const column = columns.at(-1)
    if (group !== undefined && group === lastGroup && column) column.push(step)
    else columns.push([step])
    lastGroup = group
  }
  return columns
}

/**
 * The gates and reports that wait for me. Usually one, but runs from before
 * the retro waited for the report can wait at both.
 */
export function waitingSteps(run: Run): Step[] {
  if (run.file.state !== 'waiting') return []
  return run.steps.filter(
    (s) => (s.type === 'human' || s.type === 'report') && stepState(run, s.id) === 'waiting'
  )
}

export function failedStep(run: Run): { step: Step; error?: string } | undefined {
  const step = run.steps.find((s) => stepState(run, s.id) === 'failed')
  return step && { step, error: run.file.steps[step.id]?.error }
}

export function runningSteps(run: Run): Step[] {
  return run.steps.filter((s) => stepState(run, s.id) === 'running')
}

/** Whether "Approve none" leads to a report, or the gate is the retro gate after it. */
export function reportAfter(run: Run, stepId: string): boolean {
  const index = run.steps.findIndex((s) => s.id === stepId)
  return run.steps.slice(index + 1).some((s) => s.type === 'report')
}

export const stepStateLabels: Record<StepState, string> = {
  pending: 'Not started',
  running: 'Running',
  reused: 'Used saved data',
  waiting: 'Waits for you',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped'
}

export const runStateLabels: Record<RunState, string> = {
  running: 'Running',
  waiting: 'Waits for you',
  failed: 'Failed',
  done: 'Done',
  dismissed: 'Dismissed',
  replaced: 'Replaced'
}

export const runStateVariants: Record<RunState, 'info' | 'warning' | 'error' | 'success'> = {
  running: 'info',
  waiting: 'warning',
  failed: 'error',
  done: 'success',
  dismissed: 'info',
  replaced: 'info'
}

/** One row in Today: a step that waits for me, a failed run, or a run that is going on. */
export interface RunRow {
  key: string
  run: Run
  /** The step the row is about; the pane opens on it. */
  stepId?: string
  kind: 'gate' | 'report' | 'failed' | 'running'
  label: string
  detail?: string
}

/** Today's rows for a list of runs: waiting steps first, then failures, then runs going on. */
export function runRows(runs: Run[]): RunRow[] {
  const waiting: RunRow[] = []
  const failed: RunRow[] = []
  const running: RunRow[] = []
  for (const run of runs) {
    const key = runKey(run.ref)
    for (const step of waitingSteps(run)) {
      if (step.type === 'report') {
        waiting.push({
          key: `${key}/${step.id}`,
          run,
          stepId: step.id,
          kind: 'report',
          label: 'Report ready',
          detail: run.report && plainText(run.report.summary)
        })
      } else {
        const things = run.waitingStepId === step.id ? run.things?.things.length : undefined
        waiting.push({
          key: `${key}/${step.id}`,
          run,
          stepId: step.id,
          kind: 'gate',
          label: isRetroGate(step) ? 'Retro proposals to approve' : 'Waits for approval',
          detail: things === undefined ? undefined : thingCount(things)
        })
      }
    }
    if (run.file.state === 'failed') {
      const failure = failedStep(run)
      failed.push({
        key,
        run,
        stepId: failure?.step.id,
        kind: 'failed',
        label: failure ? `Failed at ${stepTitle(failure.step)}` : 'Failed',
        detail: failure?.error
      })
    }
    if (run.file.state === 'running') {
      const [step] = runningSteps(run)
      running.push({
        key,
        run,
        stepId: step?.id,
        kind: 'running',
        label: step ? `Running ${stepTitle(step)}` : 'Running'
      })
    }
  }
  return [...waiting, ...failed, ...running]
}

function thingCount(count: number): string {
  if (count === 0) return 'Nothing to approve'
  return count === 1 ? '1 thing to approve' : `${count} things to approve`
}

// Made once: a new formatter for each date is slow enough to feel in a long list.
const CLOCK = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' })
const DAY = new Intl.DateTimeFormat([], { weekday: 'short', day: 'numeric', month: 'short' })
const DAY_AND_YEAR = new Intl.DateTimeFormat([], {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric'
})

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return CLOCK.format(date)
}

export function localDay(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The time alone for today, the day and time for older runs. */
export function formatWhen(iso: string, now: Date): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  if (localDay(date) === localDay(now)) return formatClock(iso)
  const format = date.getFullYear() === now.getFullYear() ? DAY : DAY_AND_YEAR
  return `${format.format(date)}, ${formatClock(iso)}`
}
