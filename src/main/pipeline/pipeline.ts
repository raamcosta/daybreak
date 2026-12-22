import { spawn } from 'node:child_process'
import { access, constants, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AwakeTimer } from '../power'
import type { RetroScope } from '@shared/builder'
import type { Loaded, LoadError } from '@shared/model'
import {
  AgentStep,
  ApprovedThings,
  Changes,
  HumanStep,
  Report,
  RETRO_APPROVE_STEP_ID,
  RETRO_STEP_ID,
  RunFilter,
  RunRef,
  STEP_FILES,
  Thing,
  Things,
  canWrite,
  isParallel,
  type Change,
  type InteractiveSession,
  type Run,
  type RunFile,
  type RunState,
  type Step,
  type StepRun,
  type StepState
} from '@shared/pipeline'
import type { RunsStatus } from '@shared/runs'
import {
  newSessionId,
  readOnlyRunOptions,
  readOnlyStepOptions,
  startClaudeRun,
  type ClaudeRun,
  type ClaudeRunOptions,
  type ClaudeRunOutcome,
  type GuardLocation
} from '../claude'
import type { PipelineRoutine, PipelineSource, RoutinesRepo } from '../routines'
import { interactiveClaudeCommand, shortTabName, type Herdr } from '../terminal'
import type { ClaudeEnvironment } from './claudeEnv'
import { errorText, exists, readJsonFile, readJsonOrThrow, readText, writeJsonFile } from './files'
import { addDays, coveredDays, dayBefore, dayKey, retroPeriodKey } from './periods'
import {
  agentPrompt,
  retroPrompt,
  sourcePrompt,
  summaryPrompt,
  type PromptInput,
  type RetroRunInfo,
  type SourceAsk
} from './prompts'
import { RunQueue, type RunInfo } from './queue'
import { READ_AT_ONCE, RunStore, mapSome, refText, type RunSnapshot } from './runStore'

export interface PipelineOptions {
  repo: RoutinesRepo
  guard: GuardLocation
  /** Where `claude` is and the environment to start it (and scripts) with. Called before each run. */
  claude: () => Promise<ClaudeEnvironment>
  maxConcurrent: number
  /** Pause after a usage limit that gives no reset time. */
  defaultBackoffMs: number
  /** A Claude run that takes longer is cancelled and counts as failed. */
  runTimeoutMs: number
  scriptTimeoutMs: number
  /** Counts the time limits above. Time the Mac sleeps does not count. */
  awake: AwakeTimer
  now: () => Date
  /** Models for sources and agent steps whose definition sets none. Read before each run. */
  defaultModels?: () => DefaultModels
  /** herdr, for interactive agent steps. Unset: those steps fail. */
  terminal?: Herdr
  /** Unset: the real CLI. Tests pass a fake. */
  startClaude?: (options: ClaudeRunOptions) => ClaudeRun
}

export interface DefaultModels {
  source: string
  /** Agent steps (and the retro) of routines that set no model. */
  plan: string
}

export interface StartRunRequest {
  routineId: string
  trigger: RunFile['trigger']
  /** Unset: today. */
  forDate?: string
  fresh?: boolean
}

/** A step that now waits for me, for a notification. */
export interface StepTerminalTarget {
  /** Unset: the workspace from Settings. */
  herdrWorkspace?: string
  tabName: string
  /** Where the step's Claude session ran. Unset: the step had no session. */
  cwd?: string
  sessionId?: string
  firstMessage: string
}

export interface WaitingStep {
  ref: RunRef
  routineTitle: string
  stepId: string
  kind: 'approve' | 'report'
}

/** A step that just failed while the app ran. */
export interface FailedStep {
  ref: RunRef
  routineTitle: string
  stepId: string
  error: string
}

const BUILT_IN_MODELS: DefaultModels = { source: 'sonnet', plan: 'opus' }
const SUMMARY_MODEL = 'sonnet'
const FINAL: StepState[] = ['done', 'reused', 'skipped']
const INTERRUPTED = 'The app stopped while this step ran. Retry from this step.'
const HERDR_NEEDED =
  'Start herdr first: this step runs in a herdr tab, so you can watch it. Then retry from this step.'

/** The steps the app adds after the report when the retro is due. */
const RETRO_STEP: AgentStep = AgentStep.parse({
  id: RETRO_STEP_ID,
  type: 'agent',
  // The retro's prompt is built in; this name is only shown.
  prompt: 'retro.md'
})
const RETRO_GATE: HumanStep = HumanStep.parse({
  id: RETRO_APPROVE_STEP_ID,
  type: 'human',
  kind: 'approve',
  inputs: [RETRO_STEP_ID]
})

/** `quiet` for failures found at start-up, which must not notify on every launch. */
type FailureNotice = 'notify' | 'quiet'

type StepOutcome =
  | { state: 'done' | 'reused' | 'waiting'; sessionId?: string; cwd?: string }
  | { state: 'failed'; error: string; sessionId?: string; cwd?: string }
  | { state: 'running'; sessionId: string; cwd: string; interactive: InteractiveSession }

interface RunContext {
  ref: RunRef
  file: RunFile
  snapshot: RunSnapshot
  /** The groups of steps in order: one step, or a parallel group. Retro steps included when due. */
  entries: Step[][]
  routineDir: string
}

/**
 * Runs routines as pipelines: each run goes through the routine's steps in
 * order, stops at gates and at the report, and keeps every step's output in
 * its own folder under `runs/`. All state is on disk, so a run picks up again
 * after a restart. Claude runs go through one queue.
 */
export class Pipeline {
  private readonly repo: RoutinesRepo
  private readonly store: RunStore
  private readonly queue: RunQueue
  private readonly locks = new Map<string, Promise<unknown>>()
  /** Steps running in this process, by `<run>#<step>`. */
  private readonly running = new Set<string>()
  private readonly tasks = new Set<Promise<unknown>>()
  private readonly sourceRuns = new Map<string, Promise<string>>()
  private readonly changeListeners = new Set<(refs: RunRef[]) => void>()
  private readonly queueListeners = new Set<(status: RunsStatus) => void>()
  private readonly waitingListeners = new Set<(step: WaitingStep) => void>()
  private readonly failedListeners = new Set<(step: FailedStep) => void>()

  constructor(private readonly options: PipelineOptions) {
    this.repo = options.repo
    this.store = new RunStore(options.repo.root)
    this.queue = new RunQueue({
      maxConcurrent: options.maxConcurrent,
      defaultBackoffMs: options.defaultBackoffMs,
      now: options.now
    })
    this.queue.onChange(() => this.queueChanged())
  }

  /** Where run folders live, for the interactive watcher. */
  get runsRoot(): string {
    return this.store.runsRoot
  }

  // ---------- Starting and moving runs ----------

  /** Creates the run and starts its first steps. Answers once the run exists, not when it is done. */
  async startRun(request: StartRunRequest): Promise<RunRef> {
    const routine = await this.repo.getRoutine(request.routineId)
    const now = this.options.now()
    const forDate = request.forDate ?? dayKey(now)
    const { covers: coversKind, skipWeekends } = routine.definition
    const covers = coveredDays({
      covers: coversKind,
      skipWeekends,
      forDate,
      bookmark: coversKind === 'sinceApproved' ? await this.coveredUntil(routine.id) : undefined
    })
    const ref = this.store.newRef(routine.id, now)
    const retro = await this.retroDue(routine, forDate)
    const snapshot: RunSnapshot = {
      definition: routine.definition,
      description: routine.description
    }
    const steps: Record<string, StepRun> = {}
    for (const group of entriesOf(snapshot, retro)) {
      for (const step of group) steps[step.id] = { state: 'pending' }
    }
    const file: RunFile = {
      routineId: routine.id,
      runId: ref.runId,
      trigger: request.trigger,
      forDate,
      covers,
      fresh: request.fresh ?? false,
      routineCommit: await this.repo.routineCommit(routine.id).catch(() => undefined),
      state: 'running',
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      steps,
      retro
    }
    await this.store.create(ref, file, snapshot)
    this.changed([ref])
    if (coversKind === 'sinceApproved') await this.replaceOlderRuns(ref)
    this.kick(ref)
    return ref
  }

  /**
   * The last day covered by a run of this routine that passed its first gate
   * (or got Done, when it has no gate). Undefined when there is none. Worked
   * out from the run files, so it never goes out of sync with them.
   */
  async coveredUntil(routineId: string): Promise<string | undefined> {
    const { skipWeekends } = (await this.repo.getRoutine(routineId)).definition
    let newest: string | undefined
    for (const ref of await this.store.list(routineId)) {
      const file = await this.store.read(ref).catch(() => undefined)
      if (!file) continue
      const ctx = await this.contextOf(ref, file).catch(() => undefined)
      if (!ctx || !passedFirstGate(ctx)) continue
      // Runs from before covered days collected the day before, like "dayBefore" does.
      const last = file.covers?.at(-1) ?? dayBefore(file.forDate, skipWeekends)
      if (!newest || last > newest) newest = last
    }
    return newest
  }

  /**
   * The new run covers every day the older runs of its routine cover, so the
   * ones that have not passed their first gate stop. One past its gate is
   * kept: I already approved its days.
   */
  private async replaceOlderRuns(newer: RunRef): Promise<void> {
    for (const ref of await this.store.list(newer.routineId)) {
      if (ref.date === newer.date && ref.runId === newer.runId) continue
      await this.withLock(ref, async () => {
        const ctx = await this.context(ref).catch(() => undefined)
        if (!ctx || !replaceable(ctx)) return
        await this.save(ctx, (next) => {
          next.replacedBy = newer
          for (const [id, step] of Object.entries(next.steps)) {
            // A step still running finishes on its own, and its result is then ignored.
            if (!FINAL.includes(step.state)) next.steps[id] = { ...step, state: 'skipped' }
          }
        })
      })
    }
  }

  /** Passes an approve gate with the things I approved. An empty list skips to the report. */
  async approve(ref: RunRef, stepId: string, edited: unknown[]): Promise<RunFile> {
    const file = await this.withLock(ref, async () => {
      const ctx = await this.context(ref)
      const step = findStep(ctx, stepId)
      if (step.type !== 'human') throw new Error(`Step "${stepId}" is not an approve gate`)
      if (ctx.file.steps[stepId]?.state !== 'waiting') {
        throw new Error(`Step "${stepId}" is not waiting for approval`)
      }
      const offered = await readJsonOrThrow(this.stepFile(ref, stepId, 'things'), Things)
      const approved = approvedThings(offered?.things ?? [], edited)
      if (stepId === RETRO_APPROVE_STEP_ID) await this.applyRetro(ctx, approved)
      await writeJsonFile(this.stepFile(ref, stepId, 'approved'), {
        approvedAt: this.nowIso(),
        things: approved
      } satisfies ApprovedThings)
      return this.save(ctx, (next) => {
        next.steps[stepId] = { ...next.steps[stepId], state: 'done', finishedAt: this.nowIso() }
        if (approved.length === 0) skipAfterGate(ctx, next, stepId)
      })
    })
    this.kick(ref)
    return file
  }

  /** Done on the report, with my optional "What could be better?" note. */
  async done(ref: RunRef, feedback?: string): Promise<RunFile> {
    const file = await this.withLock(ref, async () => {
      const ctx = await this.context(ref)
      const report = reportStep(ctx)
      if (ctx.file.steps[report.id]?.state !== 'waiting') {
        throw new Error('The report is not waiting for me')
      }
      const note = feedback?.trim()
      if (note) await writeFile(this.stepFile(ref, report.id, 'feedback'), `${note}\n`)
      return this.save(ctx, (next) => {
        next.steps[report.id] = {
          ...next.steps[report.id],
          state: 'done',
          finishedAt: this.nowIso()
        }
      })
    })
    this.kick(ref)
    return file
  }

  /**
   * Dismiss on the report closes only the report; the retro, if any, goes
   * on. Anywhere else it ends the run: every step left is skipped.
   */
  async dismiss(ref: RunRef): Promise<RunFile> {
    const file = await this.withLock(ref, async () => {
      const ctx = await this.context(ref)
      const report = reportStep(ctx)
      if (ctx.file.steps[report.id]?.state === 'waiting') {
        return this.save(ctx, (next) => {
          next.steps[report.id] = {
            ...next.steps[report.id],
            state: 'skipped',
            finishedAt: this.nowIso()
          }
        })
      }
      const steps = ctx.entries.flat()
      if (steps.some((step) => ctx.file.steps[step.id]?.state === 'running')) {
        throw new Error('A step is still running. Wait for it to finish, then dismiss.')
      }
      return this.save(ctx, (next) => {
        for (const step of steps) {
          const current = next.steps[step.id]
          if (!FINAL.includes(current?.state ?? 'pending')) {
            next.steps[step.id] = { ...current, state: 'skipped' }
          }
        }
      })
    })
    this.kick(ref)
    return file
  }

  /**
   * How many runs a new run of this routine would replace while they wait
   * at their gate, so "Run now" can ask first: my edits there would be lost.
   */
  async replacedAtGate(routineId: string): Promise<number> {
    const routine = await this.repo.getRoutine(routineId)
    if (routine.definition.covers !== 'sinceApproved') return 0
    let count = 0
    for (const ref of await this.store.list(routineId)) {
      const file = await this.store.read(ref).catch(() => undefined)
      if (file?.state !== 'waiting') continue
      const ctx = await this.contextOf(ref, file).catch(() => undefined)
      if (ctx && replaceable(ctx)) count += 1
    }
    return count
  }

  /** Runs the pipeline again from this step, and keeps the outputs of the steps before it. */
  async retryFrom(ref: RunRef, stepId: string): Promise<RunFile> {
    const file = await this.withLock(ref, async () => {
      const ctx = await this.context(ref)
      findStep(ctx, stepId)
      if (ctx.file.replacedBy) throw new Error('A newer run replaced this run.')
      const steps = ctx.entries.flat()
      if (steps.some((step) => ctx.file.steps[step.id]?.state === 'running')) {
        throw new Error('A step is still running. Wait for it to finish, then retry.')
      }
      if ((ctx.file.steps[stepId]?.state ?? 'pending') === 'pending') {
        throw new Error(`Step "${stepId}" has not run yet`)
      }
      const reset = stepsToReset(ctx, stepId)
      for (const id of reset)
        await rm(this.store.stepDir(ref, id), { recursive: true, force: true })
      await this.store.appendHistory(ref, { at: this.nowIso(), stepId, event: 'retry' })
      return this.save(ctx, (next) => {
        for (const id of reset) next.steps[id] = { state: 'pending' }
      })
    })
    this.kick(ref)
    return file
  }

  /** Shows the herdr tab of an interactive step. */
  async focusStep(ref: RunRef, stepId: string): Promise<void> {
    const file = await this.readFile(RunRef.parse(ref))
    const session = file.steps[stepId]?.interactive
    if (!session) throw new Error(`Step "${stepId}" is not running in a herdr tab`)
    if (!this.options.terminal) throw new Error('herdr is not set up')
    await this.options.terminal.focusTab(session)
  }

  /** What "Open in terminal" opens for one step: its own Claude session when it had one. */
  async terminalTarget(ref: RunRef, stepId: string): Promise<StepTerminalTarget> {
    const parsed = RunRef.parse(ref)
    const step = (await this.readFile(parsed)).steps[stepId]
    if (!step) throw new Error(`The run has no step "${stepId}"`)
    const { definition } = await this.store.readSnapshot(parsed)
    return {
      herdrWorkspace: definition.herdrWorkspace,
      tabName: definition.herdrTab ?? shortTabName(`${definition.title} · ${stepId}`),
      cwd: step.cwd,
      sessionId: step.sessionId,
      firstMessage: `This is step "${stepId}" of a ${definition.title} run. Its files are in ${this.store.stepDir(parsed, stepId)}. Help me with it.`
    }
  }

  // ---------- Reading runs ----------

  async list(filter: RunFilter = {}): Promise<Loaded<Run>> {
    const { routineId, states, limit } = RunFilter.parse(filter)
    const result: Loaded<Run> = { entries: [], errors: [] }
    const refs = await this.store.list(routineId)
    // A few at a time: one after another gets slow as the history grows.
    for (let from = 0; from < refs.length; from += READ_AT_ONCE) {
      const read = await mapSome(refs.slice(from, from + READ_AT_ONCE), async (ref) => {
        try {
          const file = await this.readFile(ref)
          return states && !states.includes(file.state)
            ? null
            : { run: await this.toRun(ref, file) }
        } catch (error) {
          return { error: loadError(ref, this.store.runDir(ref), error) }
        }
      })
      for (const each of read) {
        if (limit !== undefined && result.entries.length >= limit) return result
        if (!each) continue
        if (each.run) result.entries.push(each.run)
        else if (each.error) result.errors.push(each.error)
      }
    }
    return result
  }

  /** From the run folders' names only, so no run file is read. */
  async routinesByLastRun(): Promise<string[]> {
    const ids = (await this.store.list()).map((ref) => ref.routineId)
    return [...new Set(ids)]
  }

  async get(ref: RunRef): Promise<Run | null> {
    const parsed = RunRef.parse(ref)
    const file = await this.store.read(parsed)
    return file ? this.toRun(parsed, file) : null
  }

  /** The text of one step's output, or null when it has none. */
  async stepOutput(ref: RunRef, stepId: string): Promise<string | null> {
    const ctx = await this.context(ref)
    return (await this.outputText(ctx, findStep(ctx, stepId))) ?? null
  }

  /** How many runs wait for me, for the Dock badge. */
  async waitingCount(): Promise<number> {
    return (await this.list({ states: ['waiting'] })).entries.length
  }

  // ---------- Restart and interactive steps ----------

  /**
   * After a restart nothing runs in this process, so a step left `running`
   * can never finish: it fails, and "Retry from this step" picks it up. An
   * interactive step goes on in its herdr tab while the tab is there. Runs
   * that stopped between two steps go on.
   */
  async recoverRuns(): Promise<RunRef[]> {
    const recovered: RunRef[] = []
    for (const ref of await this.store.list()) {
      try {
        const file = await this.store.read(ref)
        if (!file || (file.state !== 'running' && file.state !== 'waiting')) continue
        await this.recoverRun(ref)
        recovered.push(ref)
      } catch (error) {
        console.error(`Could not recover the run ${refText(ref)}`, error)
      }
    }
    return recovered
  }

  /** Interactive steps still going on in herdr tabs. */
  async listInteractive(): Promise<{ ref: RunRef; stepId: string; paneId: string }[]> {
    const found: { ref: RunRef; stepId: string; paneId: string }[] = []
    const runs = await mapSome(await this.store.list(), async (ref) => ({
      ref,
      file: await this.store.read(ref).catch(() => undefined)
    }))
    for (const { ref, file } of runs) {
      if (!file || ['done', 'dismissed', 'replaced'].includes(file.state)) continue
      for (const [stepId, step] of Object.entries(file.steps)) {
        if (step.state === 'running' && step.interactive) {
          found.push({ ref, stepId, paneId: step.interactive.paneId })
        }
      }
    }
    return found
  }

  /** Finishes an interactive step when its output files are there and valid. False when they are not yet. */
  async completeInteractive(ref: RunRef, stepId: string): Promise<boolean> {
    const ctx = await this.context(ref)
    const step = findStep(ctx, stepId)
    if (ctx.file.steps[stepId]?.state !== 'running') return false
    const check = await this.checkOutputs(ctx, step)
    if (!check.ready && check.gaveUp) {
      await this.finishStep(ref, stepId, { state: 'failed', error: check.error })
      return true
    }
    if (!check.ready) return false
    await this.finishStep(ref, stepId, { state: 'done' })
    return true
  }

  /** The tab of an interactive step is gone before the step wrote its output. */
  async failInteractive(ref: RunRef, stepId: string, reason: string): Promise<void> {
    await this.failInteractiveStep(ref, stepId, reason, 'notify')
  }

  private async failInteractiveStep(
    ref: RunRef,
    stepId: string,
    reason: string,
    notice: FailureNotice
  ): Promise<void> {
    const ctx = await this.context(ref)
    const check = await this.checkOutputs(ctx, findStep(ctx, stepId))
    const error = check.ready ? reason : `${reason}. ${check.error}`
    await this.finishStep(ref, stepId, { state: 'failed', error }, notice)
  }

  // ---------- Sources and the queue ----------

  /**
   * "Run now" for one source. A day source collects yesterday, the newest
   * day that is over, and replaces its data. A "now" source keeps its output
   * under today, only to show as its latest output.
   */
  async runSourceNow(sourceId: string): Promise<{ period: string }> {
    const source = await this.findSource(sourceId)
    const today = dayKey(this.options.now())
    const yesterday = addDays(today, -1)
    const isDay = source.definition.reuse === 'period'
    const ask: SourceAsk = isDay
      ? { kind: 'day', day: yesterday }
      : { kind: 'now', runDay: today, covers: [yesterday] }
    const text = await this.collectSource(source, ask)
    const period = isDay ? yesterday : today
    await this.repo.writeData(period, source.id, text)
    return { period }
  }

  status(): RunsStatus {
    return { ...this.queue.status(), recent: [] }
  }

  setMaxConcurrent(value: number): void {
    this.queue.setMaxConcurrent(value)
  }

  /** Ends a usage-limit pause early. */
  resumeQueue(): void {
    this.queue.resume()
  }

  /** Runs were created or changed state. */
  onRunsChanged(listener: (refs: RunRef[]) => void): () => void {
    return subscribe(this.changeListeners, listener)
  }

  /** The queue, the running Claude runs or the pause changed. */
  onQueueChanged(listener: (status: RunsStatus) => void): () => void {
    return subscribe(this.queueListeners, listener)
  }

  /** A gate or a report now waits for me. */
  onWaiting(listener: (step: WaitingStep) => void): () => void {
    return subscribe(this.waitingListeners, listener)
  }

  /**
   * A step failed while the app ran. Not for failures found at start-up:
   * those happened while I was away, and would come again on every launch.
   */
  onFailed(listener: (step: FailedStep) => void): () => void {
    return subscribe(this.failedListeners, listener)
  }

  /** Resolves once no step runs in this process. Interactive steps in herdr don't count. */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks])
  }

  dispose(): void {
    this.queue.dispose()
  }

  // ---------- The run loop ----------

  /** Moves the run on in the background. */
  private kick(ref: RunRef): void {
    this.track(
      this.advance(ref).catch((error: unknown) =>
        console.error(`Could not move the run ${refText(ref)} on`, error)
      )
    )
  }

  /**
   * Starts every step that can start now: the next group whose steps have
   * not all finished. Gates and the report wait for me. The retro after the
   * report waits too, so it can read my "What could be better?" note. Safe to
   * call any time.
   */
  private advance(ref: RunRef): Promise<void> {
    return this.withLock(ref, async () => {
      for (;;) {
        const ctx = await this.context(ref)
        if (['done', 'dismissed', 'replaced'].includes(ctx.file.state)) return
        const next = nextSteps(ctx)
        if (next.length === 0) {
          await this.save(ctx, () => undefined)
          return
        }
        const gate = next.find((step) => step.type === 'human')
        if (gate) {
          // A gate needs no work: it either waits for me or, with nothing to approve, passes.
          await this.openGate(ctx, gate)
          continue
        }
        await this.save(ctx, (file) => {
          for (const step of next) {
            file.steps[step.id] = { state: 'running', startedAt: this.nowIso() }
          }
        })
        for (const step of next) this.launch(ctx, step)
        return
      }
    })
  }

  private launch(ctx: RunContext, step: Step): void {
    const key = `${refText(ctx.ref)}#${step.id}`
    this.running.add(key)
    const task = this.runStep(ctx, step)
      .catch((error: unknown): StepOutcome => ({ state: 'failed', error: errorText(error) }))
      .then((outcome) => this.finishStep(ctx.ref, step.id, outcome))
      .catch((error: unknown) =>
        console.error(`Could not save step ${step.id} of ${refText(ctx.ref)}`, error)
      )
      .finally(() => this.running.delete(key))
    this.track(task)
  }

  private async finishStep(
    ref: RunRef,
    stepId: string,
    outcome: StepOutcome,
    notice: FailureNotice = 'notify'
  ): Promise<void> {
    let routineTitle = ''
    const saved = await this.withLock(ref, async () => {
      const ctx = await this.context(ref)
      if (ctx.file.steps[stepId]?.state !== 'running') return false
      routineTitle = ctx.snapshot.definition.title
      if (outcome.state === 'failed') {
        await this.store.appendHistory(ref, {
          at: this.nowIso(),
          stepId,
          event: 'failed',
          error: outcome.error
        })
      }
      await this.save(ctx, (file) => {
        const current = file.steps[stepId]
        file.steps[stepId] =
          outcome.state === 'running'
            ? { ...current, ...outcome }
            : {
                state: outcome.state,
                startedAt: current?.startedAt,
                finishedAt: this.nowIso(),
                error: outcome.state === 'failed' ? outcome.error : undefined,
                sessionId: outcome.sessionId ?? current?.sessionId,
                cwd: outcome.cwd ?? current?.cwd
              }
      })
      return outcome.state !== 'running'
    })
    if (!saved) return
    this.kick(ref)
    if (outcome.state === 'failed' && notice === 'notify') {
      const failed: FailedStep = { ref, routineTitle, stepId, error: outcome.error }
      for (const listener of this.failedListeners) listener(failed)
    }
  }

  private runStep(ctx: RunContext, step: Step): Promise<StepOutcome> {
    switch (step.type) {
      case 'source':
        return this.runSourceStep(ctx, step)
      case 'agent':
        return this.runAgentStep(ctx, step)
      case 'script':
        return this.runScriptStep(ctx, step)
      case 'report':
        return this.runReportStep(ctx, step)
      case 'human':
        throw new Error('A gate does not run')
    }
  }

  // ---------- Gates ----------

  /** Copies the things of the steps right before the gate, then waits for me. */
  private async openGate(ctx: RunContext, gate: HumanStep): Promise<void> {
    const index = ctx.entries.findIndex((group) => group.some((s) => s.id === gate.id))
    const things: Thing[] = []
    for (const step of ctx.entries[index - 1] ?? []) {
      const read = await readJsonFile(this.stepFile(ctx.ref, step.id, 'things'), Things)
      if (read.status !== 'ok') continue
      for (const thing of read.value.things) {
        const taken = things.some((t) => t.id === thing.id)
        things.push(taken ? { ...thing, id: `${step.id}-${thing.id}` } : thing)
      }
    }
    await mkdir(this.store.stepDir(ctx.ref, gate.id), { recursive: true })
    await writeJsonFile(this.stepFile(ctx.ref, gate.id, 'things'), { things })
    if (things.length === 0) {
      await writeJsonFile(this.stepFile(ctx.ref, gate.id, 'approved'), {
        approvedAt: this.nowIso(),
        things: []
      } satisfies ApprovedThings)
    }
    await this.save(ctx, (file) => {
      const now = this.nowIso()
      if (things.length > 0) {
        file.steps[gate.id] = { state: 'waiting', startedAt: now }
        return
      }
      file.steps[gate.id] = { state: 'done', startedAt: now, finishedAt: now }
      skipAfterGate(ctx, file, gate.id)
    })
  }

  // ---------- Source steps ----------

  /**
   * A day source runs once for each covered day, and saves each day that is
   * over, so every routine that asks for that day later reuses it. A "now"
   * source runs once per run. The step folder gets `<day>/<source>.md` for
   * day sources and `<source>.md` for "now" sources.
   */
  private async runSourceStep(
    ctx: RunContext,
    step: Extract<Step, { type: 'source' }>
  ): Promise<StepOutcome> {
    const dir = this.store.stepDir(ctx.ref, step.id)
    await mkdir(dir, { recursive: true })
    const covers = runCovers(ctx)
    const today = dayKey(this.options.now())
    const reused = await Promise.all(
      step.sources.map(async (sourceId) => {
        const source = await this.findSource(sourceId)
        if (source.definition.reuse === 'never') {
          const runDay = ctx.file.forDate
          const text = await this.collectSource(source, { kind: 'now', runDay, covers })
          await writeFile(join(dir, `${source.id}.md`), text)
          // Kept only to show as the source's latest output; never reused.
          await this.repo.writeData(runDay, source.id, text)
          return false
        }
        let all = true
        // Days one after another: a script source must not run 14 times at once.
        for (const day of covers) {
          const over = day < today
          const cached =
            over && !ctx.file.fresh ? await this.repo.readData(day, source.id) : undefined
          const text = cached ?? (await this.sharedSourceRun(source, day, over))
          await mkdir(join(dir, day), { recursive: true })
          await writeFile(join(dir, day, `${source.id}.md`), text)
          all &&= cached !== undefined
        }
        return all
      })
    )
    return { state: reused.every(Boolean) ? 'reused' : 'done' }
  }

  /** One run per source and day at a time; a second ask joins the first. */
  private sharedSourceRun(source: PipelineSource, day: string, save: boolean): Promise<string> {
    const key = `${source.id}@${day}`
    const running = this.sourceRuns.get(key)
    if (running) return running
    const run = this.collectSource(source, { kind: 'day', day })
      .then(async (text) => {
        // A day that is not over yet would be saved half done.
        if (save) await this.repo.writeData(day, source.id, text)
        return text
      })
      .finally(() => this.sourceRuns.delete(key))
    this.sourceRuns.set(key, run)
    return run
  }

  /** Runs a source and returns its output. Rejects with a plain-words error. */
  private async collectSource(source: PipelineSource, ask: SourceAsk): Promise<string> {
    const day = ask.kind === 'day' ? ask.day : ask.runDay
    if (source.definition.kind === 'script') {
      const { env } = await this.options.claude()
      const result = await runProgram(
        '/bin/bash',
        [join(source.dir, 'run.sh'), day],
        source.dir,
        {
          ...env,
          DAYBREAK_DATE: day,
          DAYBREAK_DATES: (ask.kind === 'day' ? [day] : ask.covers).join(','),
          // Old name of DAYBREAK_DATE, for scripts that still read it.
          DAYBREAK_PERIOD: day,
          DAYBREAK_ROUTINES_ROOT: this.repo.root
        },
        this.options.scriptTimeoutMs,
        this.options.awake
      )
      if (!result.ok) throw new Error(`Source ${source.id}: run.sh failed: ${result.error}`)
      return result.stdout
    }
    const { outcome } = await this.queuedClaudeRun(
      {
        kind: 'source',
        label: `Source: ${source.definition.title}`,
        sourceId: source.id,
        period: day
      },
      {
        prompt: sourcePrompt(source, ask),
        model: source.definition.model ?? this.defaultModels().source,
        ...readOnlyRunOptions(this.options.guard, source.definition.tools)
      }
    )
    if (outcome.status === 'success' && outcome.text !== undefined) return outcome.text
    throw new Error(`Source ${source.id}: ${this.runError(outcome)}`)
  }

  // ---------- Agent steps ----------

  private async runAgentStep(ctx: RunContext, step: AgentStep): Promise<StepOutcome> {
    const dir = this.store.stepDir(ctx.ref, step.id)
    await mkdir(dir, { recursive: true })
    const prompt =
      step.id === RETRO_STEP_ID
        ? await this.retroStepPrompt(ctx, dir)
        : agentPrompt({
            routineTitle: ctx.snapshot.definition.title,
            forDate: ctx.file.forDate,
            covers: ctx.file.covers,
            task: await this.routineFile(ctx, step.prompt),
            inputs: await this.inputsOf(ctx, step),
            stepDir: dir,
            things: beforeGate(ctx, step.id),
            changes: canWrite(step),
            interactive: step.mode === 'interactive'
          })
    const promptPath = join(dir, STEP_FILES.prompt)
    await writeFile(promptPath, prompt)
    const model = step.model ?? ctx.snapshot.definition.model ?? this.defaultModels().plan
    const readTools = [...(await this.sourceTools(ctx)), ...step.tools]

    if (step.mode === 'interactive') {
      return this.startInteractive(ctx, step, { dir, promptPath, model, readTools })
    }

    const permissions = step.write
      ? { permissionMode: 'bypassPermissions' as const }
      : readOnlyStepOptions(this.options.guard, readTools, dir)
    const { outcome, sessionId } = await this.queuedClaudeRun(
      {
        kind: step.id === RETRO_STEP_ID ? 'retro' : 'plan',
        label: `${ctx.snapshot.definition.title}: ${step.id}`,
        routineId: ctx.file.routineId,
        period: ctx.file.forDate
      },
      { prompt, model, ...permissions }
    )
    const session = { sessionId, cwd: this.repo.root }
    if (outcome.status !== 'success') {
      return { state: 'failed', error: this.runError(outcome), ...session }
    }
    const outputPath = join(dir, STEP_FILES.output)
    const gaveUp = await exists(join(dir, STEP_FILES.failed))
    if (!gaveUp && !(await exists(outputPath))) await writeFile(outputPath, outcome.text ?? '')
    const check = await this.checkOutputs(ctx, step)
    if (!check.ready) return { state: 'failed', error: check.error, ...session }
    return { state: 'done', ...session }
  }

  /**
   * Opens a new herdr tab with a `claude` session that reads prompt.md. The
   * step goes on there; the watcher finishes it when its files are written.
   * It does not go through the queue: I am the one watching it.
   */
  private async startInteractive(
    ctx: RunContext,
    step: AgentStep,
    run: { dir: string; promptPath: string; model: string; readTools: string[] }
  ): Promise<StepOutcome> {
    const terminal = this.options.terminal
    if (!terminal || !(await terminal.isRunning())) throw new Error(HERDR_NEEDED)
    const workspaceLabel = ctx.snapshot.definition.herdrWorkspace ?? terminal.defaultWorkspace
    const cwd = terminal.workspaceFolders[workspaceLabel] ?? this.repo.root
    const tabLabel = shortTabName(`${ctx.snapshot.definition.title} · ${step.id}`)
    const sessionId = newSessionId()
    const guarded = readOnlyStepOptions(this.options.guard, run.readTools, run.dir)
    const command = interactiveClaudeCommand({
      sessionId,
      model: run.model,
      chrome: step.browser === 'chrome',
      permissions: step.write
        ? { kind: 'write' }
        : { kind: 'read-only', settings: guarded.settings, allowedTools: guarded.allowedTools },
      addDir: run.dir,
      firstMessage: `Read ${run.promptPath} and do it.`
    })
    const pane = await terminal.openNewTab({ workspaceLabel, tabName: tabLabel, cwd, command })
    return { state: 'running', sessionId, cwd, interactive: { ...pane, tabLabel } }
  }

  // ---------- Script steps ----------

  private async runScriptStep(
    ctx: RunContext,
    step: Extract<Step, { type: 'script' }>
  ): Promise<StepOutcome> {
    const dir = this.store.stepDir(ctx.ref, step.id)
    await mkdir(dir, { recursive: true })
    const program = join(ctx.routineDir, step.run)
    if (!(await exists(program))) throw new Error(`The script ${step.run} is missing`)
    // Never run it another way (e.g. through sh): the executable bit is the builder's sign-off.
    if (!(await isExecutable(program))) throw new Error(`${step.run} is not executable`)
    // Each input gets its own folder with only the files it passes on.
    const inputsDir = join(this.store.runDir(ctx.ref), '.inputs', step.id)
    await rm(inputsDir, { recursive: true, force: true })
    await mkdir(inputsDir, { recursive: true })
    for (const input of await this.inputsOf(ctx, step)) {
      const target = join(inputsDir, input.stepId)
      await mkdir(target, { recursive: true })
      for (const file of input.files) await copyFile(file, join(target, basename(file)))
      for (const { day, files } of input.byDay ?? []) {
        if (files.length > 0) await mkdir(join(target, day), { recursive: true })
        for (const file of files) await copyFile(file, join(target, day, basename(file)))
      }
    }
    const { env } = await this.options.claude()
    const result = await runProgram(
      program,
      [],
      ctx.routineDir,
      {
        ...env,
        DAYBREAK_INPUTS: inputsDir,
        DAYBREAK_OUT: dir,
        DAYBREAK_DATE: ctx.file.forDate,
        DAYBREAK_DATES: (ctx.file.covers ?? []).join(',')
      },
      this.options.scriptTimeoutMs,
      this.options.awake
    )
    if (!result.ok) return { state: 'failed', error: `${step.run} failed: ${result.error}` }
    const outputPath = join(dir, STEP_FILES.output)
    if (!(await exists(outputPath))) await writeFile(outputPath, result.stdout)
    const check = await this.checkOutputs(ctx, step)
    return check.ready ? { state: 'done' } : { state: 'failed', error: check.error }
  }

  // ---------- Report ----------

  /**
   * Writes report.json: the changes from every changes.json, warnings, the
   * shown outputs and a short summary. A failed summary run leaves the
   * summary empty with a warning, so the run never gets stuck here.
   */
  private async runReportStep(
    ctx: RunContext,
    step: Extract<Step, { type: 'report' }>
  ): Promise<StepOutcome> {
    const dir = this.store.stepDir(ctx.ref, step.id)
    await mkdir(dir, { recursive: true })
    const routineSteps = ctx.entries.flat().filter((s) => s.type !== 'report' && !isRetroStep(s.id))
    const changes: Report['changes'] = []
    const warnings: string[] = []
    const outputs: { stepId: string; path: string }[] = []
    for (const s of routineSteps) {
      const state = ctx.file.steps[s.id]?.state
      if (state !== 'done' && state !== 'reused') continue
      const output = join(this.store.stepDir(ctx.ref, s.id), STEP_FILES.output)
      if (await exists(output)) outputs.push({ stepId: s.id, path: output })
      if (!canWrite(s)) continue
      const read = await readJsonFile(this.stepFile(ctx.ref, s.id, 'changes'), Changes)
      if (read.status === 'missing') {
        warnings.push(
          `Step "${s.id}" can write, but did not say what it changed (no changes.json).`
        )
      } else if (read.status === 'invalid') {
        warnings.push(`Step "${s.id}" can write, but its changes.json is not valid: ${read.error}`)
      } else if (read.value.changes.length === 0) {
        warnings.push(`Step "${s.id}" can write, but recorded no changes.`)
      } else {
        changes.push(...read.value.changes.map((change) => ({ ...change, stepId: s.id })))
      }
      if (s.type === 'agent' && s.mode === 'interactive') {
        warnings.push(`Step "${s.id}" ran in an interactive session that could use any tool.`)
      }
    }
    const shown: Report['shown'] = []
    for (const stepId of step.show) {
      const text = await this.outputText(ctx, findStep(ctx, stepId))
      if (text !== undefined) shown.push({ stepId, text })
    }
    const summary = await this.summary(ctx, step, outputs, changes).catch((error: unknown) => ({
      ok: false as const,
      error: errorText(error)
    }))
    if (!summary.ok) warnings.push(`The summary could not be written: ${summary.error}`)
    const report: Report = {
      summary: summary.ok ? summary.text : '',
      changes,
      warnings,
      shown
    }
    await writeJsonFile(this.stepFile(ctx.ref, step.id, 'report'), Report.parse(report))
    return { state: 'waiting' }
  }

  private async summary(
    ctx: RunContext,
    step: Extract<Step, { type: 'report' }>,
    outputs: { stepId: string; path: string }[],
    changes: (Change & { stepId: string })[]
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const { outcome } = await this.queuedClaudeRun(
      {
        kind: 'plan',
        label: `${ctx.snapshot.definition.title}: summary`,
        routineId: ctx.file.routineId,
        period: ctx.file.forDate
      },
      {
        prompt: summaryPrompt({
          routineTitle: ctx.snapshot.definition.title,
          focus: step.focus,
          outputs,
          changes
        }),
        model: SUMMARY_MODEL,
        ...readOnlyRunOptions(this.options.guard, [])
      }
    )
    if (outcome.status === 'success' && outcome.text?.trim()) {
      return { ok: true, text: outcome.text.trim() }
    }
    return { ok: false, error: this.runError(outcome) }
  }

  // ---------- Retro ----------

  /**
   * Due when the routine has a retro and no earlier run in the same retro
   * period had one. The retro reads this run too, so the first run gets one.
   */
  private async retroDue(routine: PipelineRoutine, forDate: string): Promise<boolean> {
    const frequency = routine.definition.retro
    if (frequency === 'off') return false
    for (const ref of await this.store.list(routine.id)) {
      const file = await this.store.read(ref).catch(() => undefined)
      if (file && hadRetro(file)) {
        return retroPeriodKey(frequency, file.forDate) !== retroPeriodKey(frequency, forDate)
      }
    }
    return true
  }

  /** The runs a retro that I start myself looks at, newest first. */
  async retroRuns(routineId: string, scope: RetroScope): Promise<RetroRunInfo[]> {
    const runs: RetroRunInfo[] = []
    for (const ref of await this.store.list(routineId)) {
      if (scope.kind === 'run' && (ref.date !== scope.run.date || ref.runId !== scope.run.runId)) {
        continue
      }
      const file = await this.store.read(ref).catch(() => undefined)
      if (!file) continue
      if (scope.kind === 'period' && (file.forDate < scope.from || file.forDate > scope.to)) {
        continue
      }
      runs.push({ forDate: file.forDate, state: file.state, dir: this.store.runDir(ref) })
    }
    return runs
  }

  /** The retro looks at this run and every run since the last retro before it. */
  private async retroStepPrompt(ctx: RunContext, dir: string): Promise<string> {
    const runs: { forDate: string; state: string; dir: string }[] = []
    let reached = false
    for (const ref of await this.store.list(ctx.file.routineId)) {
      const file = await this.store.read(ref).catch(() => undefined)
      if (!file) continue
      const isThis = ref.runId === ctx.ref.runId && ref.date === ctx.ref.date
      if (!reached && !isThis) continue
      if (!isThis && hadRetro(file)) break
      reached = true
      runs.push({ forDate: file.forDate, state: file.state, dir: this.store.runDir(ref) })
    }
    const files = ctx.snapshot.definition.steps
      .flatMap((entry) => (isParallel(entry) ? entry.parallel : [entry]))
      .flatMap((step) =>
        step.type === 'agent' ? [step.prompt] : step.type === 'script' ? [step.run] : []
      )
    return retroPrompt({
      routineId: ctx.file.routineId,
      routineTitle: ctx.snapshot.definition.title,
      routineDir: ctx.routineDir,
      files: [...new Set(files)],
      runs: runs.reverse(),
      stepDir: dir
    })
  }

  /**
   * Writes the text of each approved retro proposal to its file and commits
   * them together. Checks every thing first, so a bad one writes nothing.
   */
  private async applyRetro(ctx: RunContext, things: Thing[]): Promise<void> {
    const writes = things.map((thing) => {
      if (!thing.apply) throw new Error(`"${thing.title}" names no file to change`)
      const { file, fromBlock } = thing.apply
      const block = thing.blocks.find((b) => b.id === fromBlock)
      if (block?.type !== 'markdown') {
        throw new Error(`"${thing.title}" has no markdown block "${fromBlock}"`)
      }
      // routine.md holds the steps and what they may do; that stays my decision in the builder.
      if (file === 'routine.md') throw new Error('The retro may not change routine.md')
      return { file, text: `${block.text.trimEnd()}\n` }
    })
    if (writes.length === 0) return
    const paths: string[] = []
    for (const write of writes) {
      paths.push(await this.repo.writeRoutineFile(ctx.file.routineId, write.file, write.text))
    }
    await this.repo.commitFiles(paths, `Retro: improve ${ctx.file.routineId}`)
  }

  // ---------- Step files ----------

  /**
   * Whether a step wrote what it must: output.md, and a valid things.json
   * when a gate comes next. A retro proposal must also say which file it changes.
   * A step that wrote failed.md gave up on purpose, so it can be retried.
   */
  private async checkOutputs(
    ctx: RunContext,
    step: Step
  ): Promise<{ ready: true } | { ready: false; error: string; gaveUp?: true }> {
    const failedPath = this.stepFile(ctx.ref, step.id, 'failed')
    if (await exists(failedPath)) {
      const reason = (await readFile(failedPath, 'utf8')).trim()
      return { ready: false, error: reason || 'The step wrote failed.md.', gaveUp: true }
    }
    if (!(await exists(this.stepFile(ctx.ref, step.id, 'output')))) {
      return { ready: false, error: 'The step did not write output.md.' }
    }
    if (!beforeGate(ctx, step.id)) return { ready: true }
    const read = await readJsonFile(this.stepFile(ctx.ref, step.id, 'things'), Things)
    if (read.status === 'missing') {
      return { ready: false, error: 'The step did not write things.json.' }
    }
    if (read.status === 'invalid') return { ready: false, error: read.error }
    if (step.id === RETRO_STEP_ID) {
      const bad = read.value.things.find((thing) => !thing.apply)
      if (bad) return { ready: false, error: `Retro proposal "${bad.id}" has no apply.` }
    }
    return { ready: true }
  }

  /** The files each input step passes on. A gate passes only what I approved. */
  private async inputsOf(ctx: RunContext, step: Step): Promise<PromptInput[]> {
    const inputs: PromptInput[] = []
    for (const id of step.inputs) {
      const input = findStep(ctx, id)
      const dir = this.store.stepDir(ctx.ref, id)
      const files = await existing(passedOn(input).map((name) => join(dir, name)))
      if (input.type !== 'source') {
        inputs.push({ stepId: id, files })
        continue
      }
      const byDay = await Promise.all(
        runCovers(ctx).map(async (day) => ({
          day,
          files: await existing(input.sources.map((s) => join(dir, day, `${s}.md`)))
        }))
      )
      inputs.push({ stepId: id, files, byDay })
    }
    return inputs
  }

  private async outputText(ctx: RunContext, step: Step): Promise<string | undefined> {
    const dir = this.store.stepDir(ctx.ref, step.id)
    switch (step.type) {
      case 'source': {
        const parts: string[] = []
        for (const sourceId of step.sources) {
          const text = await readText(join(dir, `${sourceId}.md`))
          if (text !== undefined) parts.push(`## ${sourceId}\n\n${text.trim()}`)
          for (const day of runCovers(ctx)) {
            const dayText = await readText(join(dir, day, `${sourceId}.md`))
            if (dayText !== undefined) parts.push(`## ${sourceId}, ${day}\n\n${dayText.trim()}`)
          }
        }
        return parts.length > 0 ? parts.join('\n\n') : undefined
      }
      case 'human':
        return (
          (await readText(join(dir, STEP_FILES.approved))) ??
          (await readText(join(dir, STEP_FILES.things)))
        )
      case 'report': {
        const report = await readJsonFile(join(dir, STEP_FILES.report), Report)
        return report.status === 'ok' ? report.value.summary : undefined
      }
      default:
        return readText(join(dir, STEP_FILES.output))
    }
  }

  private stepFile(ref: RunRef, stepId: string, file: keyof typeof STEP_FILES): string {
    return join(this.store.stepDir(ref, stepId), STEP_FILES[file])
  }

  private async routineFile(ctx: RunContext, file: string): Promise<string> {
    const text = await readText(join(ctx.routineDir, file))
    if (text === undefined) throw new Error(`The prompt file ${file} is missing`)
    return text
  }

  /** The routine's sources may use these read tools, so its read-only steps may too. */
  private async sourceTools(ctx: RunContext): Promise<string[]> {
    const ids = new Set(
      ctx.entries.flat().flatMap((step) => (step.type === 'source' ? step.sources : []))
    )
    const sources = await this.repo.listSources()
    return sources.entries.filter((s) => ids.has(s.id)).flatMap((s) => s.definition.tools)
  }

  // ---------- Run files ----------

  private async context(ref: RunRef): Promise<RunContext> {
    const parsed = RunRef.parse(ref)
    const file = await this.readFile(parsed)
    return this.contextOf(parsed, file)
  }

  private async contextOf(ref: RunRef, file: RunFile): Promise<RunContext> {
    const snapshot = await this.store.readSnapshot(ref)
    return {
      ref,
      file,
      snapshot,
      entries: entriesOf(snapshot, file.retro),
      routineDir: join(this.repo.root, 'routines', file.routineId)
    }
  }

  private async readFile(ref: RunRef): Promise<RunFile> {
    const file = await this.store.read(ref)
    if (!file) throw new Error(`No such run: ${refText(ref)}`)
    return file
  }

  /** Applies the change, works out the run's state, saves and tells the listeners. */
  private async save(ctx: RunContext, change: (file: RunFile) => void): Promise<RunFile> {
    const before = ctx.file
    const next: RunFile = structuredClone(before)
    change(next)
    next.state = runState(ctx, next)
    if (JSON.stringify(next) === JSON.stringify(before)) return before
    next.updatedAt = this.nowIso()
    await this.store.write(ctx.ref, next)
    ctx.file = next
    this.changed([ctx.ref])
    for (const step of ctx.entries.flat()) {
      const waitingNow = next.steps[step.id]?.state === 'waiting'
      if (!waitingNow || before.steps[step.id]?.state === 'waiting') continue
      const waiting: WaitingStep = {
        ref: ctx.ref,
        routineTitle: ctx.snapshot.definition.title,
        stepId: step.id,
        kind: step.type === 'report' ? 'report' : 'approve'
      }
      for (const listener of this.waitingListeners) listener(waiting)
    }
    return next
  }

  private async recoverRun(ref: RunRef): Promise<void> {
    const ctx = await this.context(ref)
    for (const [stepId, step] of Object.entries(ctx.file.steps)) {
      if (step.state !== 'running' || this.running.has(`${refText(ref)}#${stepId}`)) continue
      if (step.interactive) {
        if (await this.completeInteractive(ref, stepId)) continue
        const terminal = this.options.terminal
        if (terminal && (await terminal.paneExists(step.interactive.paneId))) continue
        await this.failInteractiveStep(
          ref,
          stepId,
          'The tab closed while the app was not running',
          'quiet'
        )
        continue
      }
      await this.finishStep(ref, stepId, { state: 'failed', error: INTERRUPTED }, 'quiet')
    }
    this.kick(ref)
  }

  private async toRun(ref: RunRef, file: RunFile): Promise<Run> {
    const ctx = await this.contextOf(ref, file)
    const steps = ctx.entries.flat()
    const waiting = steps.filter((step) => file.steps[step.id]?.state === 'waiting')
    // A waiting gate comes first: the report shows from `report` on its own.
    const gate = waiting.find((step) => step.type === 'human')
    const parallel = ctx.snapshot.definition.steps.flatMap((entry) =>
      isParallel(entry) ? [entry.parallel.map((step) => step.id)] : []
    )
    const run: Run = {
      ref,
      routineTitle: ctx.snapshot.definition.title,
      file,
      steps,
      waitingStepId: (gate ?? waiting[0])?.id,
      parallel
    }
    if (gate) {
      const things = await readJsonFile(this.stepFile(ref, gate.id, 'things'), Things)
      if (things.status === 'ok') run.things = things.value
    }
    for (const step of steps) {
      if (step.type !== 'human') continue
      const approved = await readJsonFile(this.stepFile(ref, step.id, 'approved'), ApprovedThings)
      if (approved.status === 'ok') run.approved = { ...run.approved, [step.id]: approved.value }
    }
    const report = steps.find((step) => step.type === 'report')
    if (report) {
      const read = await readJsonFile(this.stepFile(ref, report.id, 'report'), Report)
      if (read.status === 'ok') run.report = read.value
      run.feedback = (await readText(this.stepFile(ref, report.id, 'feedback')))?.trim()
    }
    return run
  }

  // ---------- Claude runs ----------

  /**
   * Queues one headless Claude run in the routines folder. Each try (after a
   * usage-limit pause) gets a new session id.
   */
  private async queuedClaudeRun(
    info: RunInfo,
    options: Pick<
      ClaudeRunOptions,
      'prompt' | 'model' | 'settings' | 'permissionMode' | 'allowedTools'
    >
  ): Promise<{ outcome: ClaudeRunOutcome; sessionId: string }> {
    let sessionId = newSessionId()
    const outcome = await this.queue.run(info, async () => {
      const environment = await this.options.claude()
      sessionId = newSessionId()
      const start = this.options.startClaude ?? startClaudeRun
      const run = start({
        ...options,
        cwd: this.repo.root,
        binary: environment.binary,
        env: environment.env,
        session: { mode: 'new', id: sessionId }
      })
      const cancelTimer = this.options.awake.after(this.options.runTimeoutMs, () => run.cancel())
      try {
        return await run.done
      } finally {
        cancelTimer()
      }
    })
    return { outcome, sessionId: outcome.sessionId ?? sessionId }
  }

  private runError(outcome: ClaudeRunOutcome): string {
    if (outcome.status === 'cancelled') {
      return `cancelled after ${Math.round(this.options.runTimeoutMs / 1000)} s`
    }
    if (outcome.status === 'success') return 'the run printed no result'
    return outcome.error ?? `claude exited with code ${outcome.exitCode}`
  }

  // ---------- Helpers ----------

  private async findSource(sourceId: string): Promise<PipelineSource> {
    const sources = await this.repo.listSources()
    const source = sources.entries.find((s) => s.id === sourceId)
    if (source) return source
    const loadError = sources.errors.find((e) => e.id === sourceId)?.error
    throw new Error(
      loadError
        ? `Source ${sourceId} could not be read: ${loadError}`
        : `Unknown source: ${sourceId}`
    )
  }

  /** One change at a time per run, so two finishing steps never overwrite each other. */
  private withLock<T>(ref: RunRef, work: () => Promise<T>): Promise<T> {
    const key = refText(ref)
    const previous = this.locks.get(key) ?? Promise.resolve()
    const next = previous.then(work)
    const tail = next.catch(() => undefined)
    this.locks.set(key, tail)
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key)
    })
    return next
  }

  private track(task: Promise<unknown>): void {
    this.tasks.add(task)
    void task.finally(() => this.tasks.delete(task))
  }

  private changed(refs: RunRef[]): void {
    for (const listener of this.changeListeners) listener(refs)
  }

  private queueChanged(): void {
    if (this.queueListeners.size === 0) return
    const status = this.status()
    for (const listener of this.queueListeners) listener(status)
  }

  private defaultModels(): DefaultModels {
    return this.options.defaultModels?.() ?? BUILT_IN_MODELS
  }

  private nowIso(): string {
    return this.options.now().toISOString()
  }
}

// ---------- Pure helpers ----------

function entriesOf(snapshot: RunSnapshot, retro: boolean): Step[][] {
  const entries = snapshot.definition.steps.map((entry) =>
    isParallel(entry) ? entry.parallel : [entry]
  )
  return retro ? [...entries, [RETRO_STEP], [RETRO_GATE]] : entries
}

/** A run I dismissed before its retro started had no retro, so its runs go to the next one. */
function hadRetro(file: RunFile): boolean {
  return file.retro && file.steps[RETRO_STEP_ID]?.state !== 'skipped'
}

function isRetroStep(stepId: string): boolean {
  return stepId === RETRO_STEP_ID || stepId === RETRO_APPROVE_STEP_ID
}

/** What a step passes on to the steps that name it as an input. */
function passedOn(step: Step): string[] {
  switch (step.type) {
    case 'source':
      return step.sources.map((sourceId) => `${sourceId}.md`)
    case 'human':
      return [STEP_FILES.approved]
    case 'report':
      return [STEP_FILES.report]
    default:
      return [STEP_FILES.output, STEP_FILES.changes]
  }
}

/** The pending steps to start now, or none when the run waits, runs or failed. */
function nextSteps(ctx: RunContext): Step[] {
  for (const group of ctx.entries) {
    const states = group.map((step) => ctx.file.steps[step.id]?.state ?? 'pending')
    if (states.every((state) => FINAL.includes(state))) continue
    if (states.some((state) => state === 'waiting' || state === 'running' || state === 'failed')) {
      return []
    }
    return group.filter((step) => (ctx.file.steps[step.id]?.state ?? 'pending') === 'pending')
  }
  return []
}

/**
 * A retry runs the step again, with the steps of its group that did not
 * finish, and every step after it. A retro that already finished stays as it
 * is when an earlier step is retried, so its changes are never applied twice.
 */
function stepsToReset(ctx: RunContext, stepId: string): Set<string> {
  const index = ctx.entries.findIndex((group) => group.some((s) => s.id === stepId))
  const reset = new Set<string>([stepId])
  for (const sibling of ctx.entries[index]) {
    if (!FINAL.includes(ctx.file.steps[sibling.id]?.state ?? 'pending')) reset.add(sibling.id)
  }
  const retroFinished = FINAL.includes(ctx.file.steps[RETRO_APPROVE_STEP_ID]?.state ?? 'pending')
  for (const group of ctx.entries.slice(index + 1)) {
    for (const step of group) {
      if (isRetroStep(step.id) && retroFinished) continue
      reset.add(step.id)
    }
  }
  return reset
}

function runState(ctx: RunContext, file: RunFile): RunState {
  if (file.replacedBy) return 'replaced'
  const steps = ctx.entries.flat()
  const states = steps.map((step) => file.steps[step.id]?.state ?? 'pending')
  if (states.includes('waiting')) return 'waiting'
  if (states.includes('running')) return 'running'
  if (states.includes('failed')) return 'failed'
  if (states.includes('pending')) return 'running'
  const report = steps.find((step) => step.type === 'report')
  return report && file.steps[report.id]?.state === 'skipped' ? 'dismissed' : 'done'
}

function findStep(ctx: RunContext, stepId: string): Step {
  const step = ctx.entries.flat().find((s) => s.id === stepId)
  if (!step) throw new Error(`The run has no step "${stepId}"`)
  return step
}

function reportStep(ctx: RunContext): Extract<Step, { type: 'report' }> {
  const report = ctx.entries.flat().find((s) => s.type === 'report')
  if (report?.type !== 'report') throw new Error('The run has no report step')
  return report
}

/**
 * I passed the run's first gate (approving some, all or none), or clicked
 * Done on the report of a routine without a gate. Dismissing passes neither.
 */
function passedFirstGate(ctx: RunContext): boolean {
  const steps = ctx.entries.flat().filter((step) => !isRetroStep(step.id))
  const gate = steps.find((step) => step.type === 'human') ?? steps.find((s) => s.type === 'report')
  return gate !== undefined && ctx.file.steps[gate.id]?.state === 'done'
}

/** A newer run may replace this one: it has not passed its first gate and is not over. */
function replaceable(ctx: RunContext): boolean {
  return ['running', 'waiting', 'failed'].includes(ctx.file.state) && !passedFirstGate(ctx)
}

/** The days a run covers. Runs from before covered days collected the day before. */
function runCovers(ctx: RunContext): string[] {
  return ctx.file.covers ?? [dayBefore(ctx.file.forDate, ctx.snapshot.definition.skipWeekends)]
}

async function existing(paths: string[]): Promise<string[]> {
  const found: string[] = []
  for (const path of paths) if (await exists(path)) found.push(path)
  return found
}

/** True when the entry right after the step's own is an approve gate. */
function beforeGate(ctx: RunContext, stepId: string): boolean {
  const index = ctx.entries.findIndex((group) => group.some((s) => s.id === stepId))
  const next = ctx.entries[index + 1]
  return next?.length === 1 && next[0].type === 'human'
}

/** When I approve nothing, the steps between the gate and the report don't run. */
function skipAfterGate(ctx: RunContext, file: RunFile, gateId: string): void {
  const index = ctx.entries.findIndex((group) => group.some((s) => s.id === gateId))
  for (const group of ctx.entries.slice(index + 1)) {
    if (group[0].type === 'report' || isRetroStep(group[0].id)) return
    for (const step of group) file.steps[step.id] = { state: 'skipped' }
  }
}

/**
 * The things I approved, after my edits. Only things that were offered, and
 * never a changed `apply`: which file a retro proposal writes is not mine to edit here.
 */
function approvedThings(offered: Thing[], edited: unknown[]): Thing[] {
  const seen = new Set<string>()
  return edited.map((raw) => {
    const thing = Thing.parse(raw)
    const original = offered.find((t) => t.id === thing.id)
    if (!original) throw new Error(`"${thing.id}" was not offered at this gate`)
    if (seen.has(thing.id)) throw new Error(`"${thing.id}" is approved twice`)
    seen.add(thing.id)
    return { ...thing, apply: original.apply }
  })
}

function loadError(ref: RunRef, dir: string, error: unknown): LoadError {
  return { id: refText(ref), dir, error: errorText(error) }
}

function subscribe<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const MAX_PROGRAM_OUTPUT = 32 * 1024 * 1024

type ProgramResult = { ok: true; stdout: string } | { ok: false; error: string }

function runProgram(
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  awake: AwakeTimer
): Promise<ProgramResult> {
  return new Promise((resolve) => {
    // Own process group, so the time limit also stops what the script started.
    const child = spawn(program, args, { cwd, env, detached: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let size = 0
    let problem: string | undefined
    const stop = (reason: string): void => {
      problem ??= reason
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill()
      }
    }
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_PROGRAM_OUTPUT) stop('printed too much output')
      else into.push(chunk)
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    const cancelTimer = awake.after(timeoutMs, () =>
      stop(`stopped after ${Math.round(timeoutMs / 1000)} s`)
    )
    child.on('error', (error) => {
      cancelTimer()
      resolve({ ok: false, error: error.message })
    })
    child.on('close', (code, signal) => {
      cancelTimer()
      const errorText = Buffer.concat(stderr).toString('utf8').trim()
      if (problem) resolve({ ok: false, error: problem })
      else if (code === 0) resolve({ ok: true, stdout: Buffer.concat(stdout).toString('utf8') })
      else resolve({ ok: false, error: errorText || `exited with ${signal ?? `code ${code}`}` })
    })
  })
}
