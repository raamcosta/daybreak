import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import {
  ApprovedThings,
  Changes,
  RETRO_APPROVE_STEP_ID,
  RETRO_STEP_ID,
  Report,
  RoutineDefinition,
  RunFile,
  Things,
  canWrite,
  flatSteps,
  isParallel,
  type Change,
  type StepRun,
  type StepState,
  type Thing
} from '@shared/pipeline'
import { writeRoutine, makeScriptsExecutable } from '../../main/builder/definitions'
import { dayKey } from '../../main/pipeline'
import { writeJsonFile } from '../../main/pipeline/files'
import { dayBefore } from '../../main/pipeline/periods'
import { agentPrompt, type PromptInput } from '../../main/pipeline/prompts'
import { RunStore, type HistoryEntry } from '../../main/pipeline/runStore'
import { RoutinesRepo, type PipelineRoutine } from '../../main/routines'
import { dataMoveMarker } from '../../main/routines/dataMove'
import { SchedulerStore, schedulerStatePath } from '../../main/scheduler'
import {
  BUILDKITE,
  CI_REPORT,
  GITHUB_CI,
  REMINDERS,
  STANDUP,
  TEAM_ACTIVITY,
  ciChanges,
  outputs,
  retroThings,
  routines,
  sourceMd,
  sources,
  standupChanges,
  standupThings,
  summaries
} from './content'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

type ThingInput = z.input<typeof Thing>

/** What one step of a seeded run did, and the files it left in its folder. */
interface StepSeed {
  state: StepState
  error?: string
  output?: string
  /** A source step's data, by source id. */
  data?: Record<string, string>
  things?: ThingInput[]
  approved?: ThingInput[]
  changes?: Change[]
  /** The report's own parts; its changes and shown outputs come from the other steps. */
  report?: { summary: string; warnings?: string[] }
  feedback?: string
}

interface RunSeed {
  routineId: string
  at: Date
  state: RunFile['state']
  retro?: boolean
  /** Steps left out are pending. */
  steps: Record<string, StepSeed>
  history?: Omit<HistoryEntry, 'at'>[]
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

/**
 * Fills an empty routines folder with three sources, three routines and runs in
 * every state Today and History show. The runs are written with the engine's
 * own run store and schemas, so the real engine reads and moves them on.
 */
export async function seedDemo(root: string, now: Date): Promise<void> {
  const repo = new RoutinesRepo({ root, now: () => now })
  await repo.ensure()
  for (const sourceId of Object.keys(sources)) {
    await put(join(root, 'sources', sourceId, 'source.md'), sourceMd(sourceId))
  }
  for (const [routineId, { definition, files }] of Object.entries(routines)) {
    const parsed = RoutineDefinition.parse(definition)
    await writeRoutine(root, routineId, parsed)
    for (const [name, content] of Object.entries(files)) {
      await put(join(root, 'routines', routineId, name), content)
    }
    await makeScriptsExecutable(join(root, 'routines', routineId), parsed)
  }
  await repo.commitDefinitions('Add the demo routines')

  const today = dayKey(now)
  // Saved data for the sources that reuse it, so "Run now" shows "Used saved data". A run
  // reuses data by the day it covers, and the demo routines cover the day before. The folder
  // is new, so it is marked as laid out that way: the move of old data must not touch it.
  const covered = dayBefore(today, false)
  await mkdir(dirname(dataMoveMarker(root)), { recursive: true })
  await writeFile(dataMoveMarker(root), `${now.toISOString()}\n`)
  await repo.writeData(covered, TEAM_ACTIVITY, sources[TEAM_ACTIVITY].data)
  await repo.writeData(covered, BUILDKITE, sources[BUILDKITE].data)

  const seeder = new RunSeeder(repo)
  for (const run of demoRuns(now)) await seeder.seed(run)

  // Without this the scheduler would start every routine for today the moment the demo starts.
  const scheduler = new SchedulerStore(schedulerStatePath(root))
  for (const routineId of Object.keys(routines)) await scheduler.markCompleted(routineId, today)
}

function demoRuns(now: Date): RunSeed[] {
  const ago = (minutes: number): Date => new Date(now.getTime() - minutes * MINUTE_MS)
  const daysAgo = (days: number, minutes = 0): Date =>
    new Date(now.getTime() - days * DAY_MS - minutes * MINUTE_MS)
  const data = (sourceId: string): Record<string, string> => ({
    [sourceId]: sources[sourceId].data
  })
  const ciSteps = (report: StepSeed): Record<string, StepSeed> => ({
    github: { state: 'done', data: data(GITHUB_CI) },
    buildkite: { state: 'reused', data: data(BUILDKITE) },
    summarize: { state: 'done', output: outputs[`${CI_REPORT}/summarize`] },
    'file-ticket': {
      state: 'done',
      output: outputs[`${CI_REPORT}/file-ticket`],
      changes: ciChanges
    },
    'post-status': {
      state: 'done',
      output: 'CI is green apart from one flaky job, so there was no status to post.\n',
      changes: []
    },
    report
  })
  const ciReport = {
    summary: summaries[CI_REPORT],
    warnings: ['Step "post-status" can write, but recorded no changes.']
  }
  const [dailyNote, standupPost] = standupThings()
  const shorterPost = {
    ...standupPost,
    blocks: [
      {
        id: 'post',
        type: 'markdown' as const,
        label: 'Post',
        text: 'Yesterday: app start speed-up merged.\nToday: reviews, then the flaky e2e job.'
      }
    ]
  }

  return [
    // A gate that waits for me, with two things to approve.
    {
      routineId: STANDUP,
      at: ago(25),
      state: 'waiting',
      steps: {
        activity: { state: 'reused', data: data(TEAM_ACTIVITY) },
        draft: { state: 'done', output: outputs[`${STANDUP}/draft`], things: standupThings() },
        approve: { state: 'waiting', things: standupThings() }
      }
    },
    // A report that waits for me: two sources at the same time, changes with links, a warning.
    {
      routineId: CI_REPORT,
      at: ago(40),
      state: 'waiting',
      steps: ciSteps({ state: 'waiting', report: ciReport })
    },
    // A failed run, for "Retry from this step".
    {
      routineId: REMINDERS,
      at: ago(15),
      state: 'failed',
      steps: {
        prs: { state: 'reused', data: data(TEAM_ACTIVITY) },
        triage: {
          state: 'failed',
          error: 'The GitHub MCP server did not answer in time.'
        }
      },
      history: [
        {
          stepId: 'triage',
          event: 'failed',
          error: 'The GitHub MCP server did not answer in time.'
        }
      ]
    },
    // Yesterday's standup: done, and its retro proposals wait for me.
    {
      routineId: STANDUP,
      at: daysAgo(1, 10),
      state: 'waiting',
      retro: true,
      steps: {
        activity: { state: 'done', data: data(TEAM_ACTIVITY) },
        draft: { state: 'done', output: outputs[`${STANDUP}/draft`], things: standupThings() },
        approve: { state: 'done', things: standupThings(), approved: [dailyNote, shorterPost] },
        post: { state: 'done', output: outputs[`${STANDUP}/post`], changes: standupChanges },
        report: {
          state: 'done',
          report: { summary: summaries[STANDUP] },
          feedback: 'The post was too long again.'
        },
        [RETRO_STEP_ID]: { state: 'done', output: outputs.retro, things: retroThings() },
        [RETRO_APPROVE_STEP_ID]: { state: 'waiting', things: retroThings() }
      }
    },
    // History: an older run I finished, and one I dismissed.
    {
      routineId: CI_REPORT,
      at: daysAgo(2, 30),
      state: 'done',
      steps: ciSteps({ state: 'done', report: ciReport, feedback: 'Link the failing run too.' })
    },
    {
      routineId: REMINDERS,
      at: daysAgo(1),
      state: 'dismissed',
      steps: {
        prs: { state: 'done', data: data(TEAM_ACTIVITY) },
        triage: { state: 'done', output: outputs[`${REMINDERS}/triage`] },
        report: { state: 'skipped', report: { summary: summaries[REMINDERS] } }
      }
    }
  ]
}

/** Writes runs the way the engine leaves them, through its run store. */
class RunSeeder {
  private readonly store: RunStore

  constructor(private readonly repo: RoutinesRepo) {
    this.store = new RunStore(repo.root)
  }

  async seed(seed: RunSeed): Promise<void> {
    const routine = await this.repo.getRoutine(seed.routineId)
    const entries = routine.definition.steps.map((entry) =>
      isParallel(entry) ? entry.parallel.map((step) => step.id) : [entry.id]
    )
    if (seed.retro) entries.push([RETRO_STEP_ID], [RETRO_APPROVE_STEP_ID])

    const ref = this.store.newRef(routine.id, seed.at)
    let clock = seed.at.getTime()
    const steps: Record<string, StepRun> = {}
    for (const group of entries) {
      const startedAt = new Date(clock).toISOString()
      clock += 40_000
      for (const stepId of group) steps[stepId] = stepRun(seed.steps[stepId], startedAt, clock)
    }
    const file = RunFile.parse({
      routineId: routine.id,
      runId: ref.runId,
      trigger: 'schedule',
      forDate: dayKey(seed.at),
      routineCommit: await this.repo.routineCommit(routine.id),
      state: seed.state,
      startedAt: seed.at.toISOString(),
      updatedAt: new Date(clock).toISOString(),
      steps,
      retro: seed.retro ?? false
    })
    await this.store.create(ref, file, {
      definition: routine.definition,
      description: routine.description
    })

    const dir = (stepId: string): string => this.store.stepDir(ref, stepId)
    const at = new Date(clock).toISOString()
    for (const [stepId, step] of Object.entries(seed.steps)) {
      await this.writeStep(dir(stepId), step, at)
    }
    await this.writeReport(routine, seed, dir)
    await this.writePrompts(routine, seed, entries, dir)
    for (const entry of seed.history ?? []) {
      await this.store.appendHistory(ref, { ...entry, at: seed.at.toISOString() })
    }
  }

  private async writeStep(dir: string, step: StepSeed, at: string): Promise<void> {
    await mkdir(dir, { recursive: true })
    for (const [sourceId, text] of Object.entries(step.data ?? {})) {
      await writeFile(join(dir, `${sourceId}.md`), text)
    }
    if (step.things) {
      await writeJsonFile(join(dir, 'things.json'), Things.parse({ things: step.things }))
    }
    if (step.approved) {
      await writeJsonFile(
        join(dir, 'approved.json'),
        ApprovedThings.parse({ approvedAt: at, things: step.approved })
      )
    }
    if (step.changes) {
      await writeJsonFile(join(dir, 'changes.json'), Changes.parse({ changes: step.changes }))
    }
    if (step.feedback) await writeFile(join(dir, 'feedback.md'), `${step.feedback}\n`)
    if (step.output !== undefined) await writeFile(join(dir, 'output.md'), step.output)
  }

  /** report.json as the report step builds it: every change in step order, and the shown outputs. */
  private async writeReport(
    routine: PipelineRoutine,
    seed: RunSeed,
    dir: (stepId: string) => string
  ): Promise<void> {
    const steps = flatSteps(routine.definition.steps)
    const reportStep = steps.find((step) => step.type === 'report')
    const parts = reportStep && seed.steps[reportStep.id]?.report
    if (reportStep?.type !== 'report' || !parts) return
    const changes = steps.flatMap((step) =>
      canWrite(step)
        ? (seed.steps[step.id]?.changes ?? []).map((change) => ({ ...change, stepId: step.id }))
        : []
    )
    const shown = reportStep.show.flatMap((stepId) => {
      const text = seed.steps[stepId]?.output
      return text === undefined ? [] : [{ stepId, text }]
    })
    const report = Report.parse({ ...parts, changes, shown })
    await writeJsonFile(join(dir(reportStep.id), 'report.json'), report)
  }

  /** prompt.md of each agent step that ran, from the engine's own prompt builder. */
  private async writePrompts(
    routine: PipelineRoutine,
    seed: RunSeed,
    entries: string[][],
    dir: (stepId: string) => string
  ): Promise<void> {
    const steps = flatSteps(routine.definition.steps)
    for (const step of steps) {
      if (step.type !== 'agent' || !seed.steps[step.id]) continue
      const index = entries.findIndex((group) => group.includes(step.id))
      const next = entries[index + 1]
      const inputs: PromptInput[] = []
      for (const id of step.inputs) {
        const names = await readdir(dir(id)).catch(() => [])
        const files = names.filter((name) => passedOn(name)).map((name) => join(dir(id), name))
        inputs.push({ stepId: id, files })
      }
      const prompt = agentPrompt({
        routineTitle: routine.definition.title,
        forDate: dayKey(seed.at),
        task: routines[routine.id].files[step.prompt],
        inputs,
        stepDir: dir(step.id),
        things: next?.length === 1 && steps.find((s) => s.id === next[0])?.type === 'human',
        changes: canWrite(step),
        interactive: step.mode === 'interactive'
      })
      await writeFile(join(dir(step.id), 'prompt.md'), prompt)
    }
  }
}

/** The files a step hands to the steps after it: never its own prompt or a gate's offer. */
function passedOn(name: string): boolean {
  return name !== 'prompt.md' && name !== 'things.json'
}

function stepRun(seed: StepSeed | undefined, startedAt: string, end: number): StepRun {
  if (!seed || seed.state === 'pending') return { state: 'pending' }
  const finishedAt = new Date(end).toISOString()
  switch (seed.state) {
    case 'waiting':
    case 'running':
      return { state: seed.state, startedAt }
    case 'failed':
      return { state: 'failed', startedAt, finishedAt, error: seed.error }
    default:
      return { state: seed.state, startedAt, finishedAt }
  }
}
