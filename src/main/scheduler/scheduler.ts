import type { Loaded } from '@shared/model'
import type { SchedulerStatus } from '@shared/scheduler'
import type { PipelineRoutine } from '../routines'
import { nextRunAt, planDueRuns } from './planner'
import type { SchedulerStore } from './store'

/** Starts one scheduled run of a routine for one day. Resolves once the run exists, not when it is done. */
export interface RoutineRunner {
  startScheduledRun(routineId: string, forDate: string): Promise<unknown>
}

export interface SchedulerRepo {
  listPipelineRoutines(): Promise<Loaded<PipelineRoutine>>
  /** Drafts (routines not saved by the builder yet) never run on their schedule. */
  savedRoutineIds(): Promise<Set<string>>
  /** Saved routines with unsaved changes (theirs or of a source they use). Their runs wait. */
  editedRoutineIds(): Promise<Set<string>>
}

export interface SchedulerTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** If the Mac sleeps, and a call when it wakes for real. */
export interface SleepState {
  readonly asleep: boolean
  onAwake(listener: () => void): void
}

export interface SchedulerOptions {
  repo: SchedulerRepo
  runner: RoutineRunner
  store: SchedulerStore
  now: () => Date
  timers: SchedulerTimers
  power: SleepState
  /** How long to wait before trying again when a run could not start. */
  retryAfterMinutes: number
  log?: (message: string, error?: unknown) => void
}

const TICK_MS = 60_000
const MINUTE_MS = 60_000

/**
 * Starts the scheduled runs, one per due day, including the days missed while
 * the Mac was asleep or off. Nothing starts while the Mac sleeps. A run that starts counts as done for its day,
 * even when it later fails: it then waits in Today for "Retry from this step".
 */
export class Scheduler {
  private handle: unknown
  private ticking: Promise<void> | undefined
  private readonly failedAt = new Map<string, number>()
  private readonly log: (message: string, error?: unknown) => void

  constructor(private readonly options: SchedulerOptions) {
    this.log = options.log ?? ((message, error) => console.error(message, error ?? ''))
  }

  /** Last scheduled day and next scheduled run of each routine that loads. */
  async status(): Promise<SchedulerStatus> {
    const now = this.options.now()
    const { entries } = await this.options.repo.listPipelineRoutines()
    const [saved, edited] = await Promise.all([
      this.options.repo.savedRoutineIds(),
      this.options.repo.editedRoutineIds()
    ])
    const lastCompleted = this.options.store.lastCompleted()
    const routines: SchedulerStatus['routines'] = {}
    for (const routine of entries) {
      const draft = !saved.has(routine.id)
      const editing = edited.has(routine.id)
      const held = editing && planDueRuns([routine], lastCompleted, now).length > 0
      routines[routine.id] = {
        lastPeriod: lastCompleted[routine.id],
        nextRunAt: draft || held ? undefined : nextRunAt(routine.definition, now)?.toISOString(),
        ...(draft && { draft }),
        ...(editing && { editing }),
        ...(held && { held })
      }
    }
    return { routines }
  }

  /** Ticks now, then every minute and whenever the Mac wakes or unlocks. */
  start(): void {
    if (this.handle !== undefined) return
    this.handle = this.options.timers.setInterval(() => void this.tick(), TICK_MS)
    this.options.power.onAwake(() => void this.tick())
    void this.tick()
  }

  stop(): void {
    if (this.handle === undefined) return
    this.options.timers.clearInterval(this.handle)
    this.handle = undefined
  }

  /** One pass: starts the due runs. Overlapping calls share the pass. */
  tick(): Promise<void> {
    this.ticking ??= this.startDueRuns()
      .catch((error: unknown) => this.log('Could not start due routines', error))
      .finally(() => {
        this.ticking = undefined
      })
    return this.ticking
  }

  private async startDueRuns(): Promise<void> {
    // The minute timer also fires in the short wakes while the lid is closed. A run started
    // then freezes when the Mac sleeps again, so the runs wait until I open the Mac.
    if (this.options.power.asleep) return
    const now = this.options.now()
    const { entries, errors } = await this.options.repo.listPipelineRoutines()
    for (const error of errors) this.log(`Routine ${error.id} could not be read: ${error.error}`)
    const saved = await this.options.repo.savedRoutineIds()
    // A run of a routine I am editing would use half-done files. It is not marked done, so it
    // starts on the first tick after I save or discard the changes.
    const edited = await this.options.repo.editedRoutineIds()
    const ready = entries.filter((routine) => saved.has(routine.id) && !edited.has(routine.id))
    const due = planDueRuns(ready, this.options.store.lastCompleted(), now).filter(
      (run) => !this.waitingToRetry(run.routineId, now)
    )
    // Oldest day first, and stop a routine at the first day that can't start, so no day is skipped.
    const stopped = new Set<string>()
    for (const run of due) {
      if (stopped.has(run.routineId)) continue
      try {
        await this.options.runner.startScheduledRun(run.routineId, run.forDate)
        this.failedAt.delete(run.routineId)
        await this.options.store.markCompleted(run.routineId, run.forDate)
      } catch (error) {
        this.log(`Could not start ${run.routineId} for ${run.forDate}`, error)
        this.failedAt.set(run.routineId, this.options.now().getTime())
        stopped.add(run.routineId)
      }
    }
  }

  private waitingToRetry(routineId: string, now: Date): boolean {
    const failed = this.failedAt.get(routineId)
    return (
      failed !== undefined && now.getTime() - failed < this.options.retryAfterMinutes * MINUTE_MS
    )
  }
}
