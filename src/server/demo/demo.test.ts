import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  ApprovedThings,
  Changes,
  Report,
  RoutineDefinition,
  RunFile,
  Things,
  type Run,
  type RunRef
} from '@shared/pipeline'
import type { Loaded } from '@shared/model'
import type { BuilderSubmitResult } from '@shared/builder'
import { RunSnapshot } from '../../main/pipeline/runStore'
import { RoutinesRepo, runGit } from '../../main/routines'
import { startServer, type RunningServer } from '../server'
import { setupDemo, type Demo } from '.'

let demo: Demo
let server: RunningServer
let repo: RoutinesRepo

beforeAll(async () => {
  demo = await setupDemo(resolve('.'), new Date())
  const rendererDir = join(demo.root, '..', 'web')
  await mkdir(rendererDir)
  server = await startServer({
    port: 0,
    rendererDir,
    paths: { isPackaged: false, resourcesPath: '', appPath: resolve('.') },
    routinesRoot: demo.root,
    claude: demo.claude,
    skillsRoot: demo.skillsRoot,
    demo: true
  })
  await server.wired.ready
  repo = new RoutinesRepo({ root: demo.root })
})

afterAll(async () => {
  await server.close()
  await demo.cleanup()
})

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  server.registry.invoke(channel, args) as Promise<T>

const list = async (): Promise<Run[]> => {
  const loaded = await invoke<Loaded<Run>>('pipeline:list', {})
  expect(loaded.errors).toEqual([])
  return loaded.entries
}

async function findRun(routineId: string, match: (run: Run) => boolean): Promise<Run> {
  const run = (await list()).find((r) => r.ref.routineId === routineId && match(r))
  if (!run) throw new Error(`No ${routineId} run like that`)
  return run
}

async function waitFor(ref: RunRef, until: (run: Run) => boolean): Promise<Run> {
  let run: Run | null = null
  for (let i = 0; i < 300; i++) {
    run = await invoke<Run | null>('pipeline:get', ref)
    if (run && until(run)) return run
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`The run never got there: ${JSON.stringify(run?.file, null, 2)}`)
}

const stepStates = (run: Run): Record<string, string> =>
  Object.fromEntries(Object.entries(run.file.steps).map(([id, step]) => [id, step.state]))

const SCHEMAS: Record<string, z.ZodType> = {
  'run.json': RunFile,
  'routine.json': RunSnapshot,
  'things.json': Things,
  'approved.json': ApprovedThings,
  'changes.json': Changes,
  'report.json': Report
}

describe('demo seed', () => {
  it('has sources and routines in the pipeline format', async () => {
    const sources = await repo.listSources()
    const routines = await repo.listPipelineRoutines()
    expect(sources.errors).toEqual([])
    expect(routines.errors).toEqual([])
    expect(sources.entries.map((s) => s.id)).toEqual(['buildkite', 'github-ci', 'team-activity'])
    expect(routines.entries.map((r) => r.id)).toEqual([
      'ci-report',
      'review-reminders',
      'standup-notes'
    ])
    for (const routine of routines.entries) {
      expect(RoutineDefinition.safeParse(routine.definition).success).toBe(true)
    }
  })

  it('writes run files that match the engine schemas', async () => {
    const runsRoot = join(demo.root, 'runs')
    const files = (await readdir(runsRoot, { recursive: true })).filter((f) => f.endsWith('.json'))
    expect(files.length).toBeGreaterThan(20)
    for (const file of files) {
      const schema = SCHEMAS[file.split('/').pop() ?? '']
      expect(schema, file).toBeDefined()
      const parsed = schema.safeParse(JSON.parse(await readFile(join(runsRoot, file), 'utf8')))
      expect(parsed.success, file).toBe(true)
    }
  })

  it('shows a gate, a report, a failed run, a retro gate and older runs', async () => {
    const runs = await list()
    const gate = runs.find((r) => r.waitingStepId === 'approve')
    const report = runs.find((r) => r.ref.routineId === 'ci-report' && r.file.state === 'waiting')
    const failed = runs.find((r) => r.file.state === 'failed')
    const retro = runs.find((r) => r.waitingStepId === 'retro-approve')

    expect(gate?.things?.things.map((t) => t.blocks[0].type)).toEqual(['markdown', 'markdown'])
    expect(report?.waitingStepId).toBe('report')
    expect(report?.parallel).toEqual([['github', 'buildkite']])
    expect(report?.report?.changes.map((c) => c.link)).toEqual([
      expect.stringMatching(/^https:/),
      expect.stringMatching(/^https:/)
    ])
    expect(report?.report?.warnings).toEqual([
      'Step "post-status" can write, but recorded no changes.'
    ])
    expect(report?.report?.shown.map((s) => s.stepId)).toEqual(['summarize'])
    expect(failed?.file.steps.triage).toMatchObject({ state: 'failed', error: expect.any(String) })
    expect(retro?.things?.things[0].apply).toEqual({ file: 'draft.md', fromBlock: 'new-text' })
    expect(retro?.feedback).toBe('The post was too long again.')
    expect(runs.map((r) => r.file.state)).toEqual(expect.arrayContaining(['done', 'dismissed']))
  })
})

describe('demo runs, with the real engine and the fake claude', () => {
  it('approves a gate, runs the write step and waits at the report', async () => {
    const gate = await findRun('standup-notes', (r) => r.waitingStepId === 'approve')
    const [first] = gate.things?.things ?? []
    await invoke('pipeline:approve', { ref: gate.ref, stepId: 'approve', things: [first] })

    const run = await waitFor(gate.ref, (r) => r.waitingStepId === 'report')
    expect(run.approved?.approve.things.map((t) => t.id)).toEqual(['daily-note'])
    expect(run.report?.summary).toContain('#team-app')
    expect(run.report?.changes.map((c) => c.stepId)).toEqual(['post', 'post'])
    expect(run.report?.warnings).toEqual([])

    await invoke('pipeline:done', { ref: gate.ref, feedback: 'Fine.' })
    const done = await waitFor(gate.ref, (r) => r.file.state === 'done')
    expect(done.feedback).toBe('Fine.')
  }, 30_000)

  it('retries a failed step and goes on to the report', async () => {
    const failed = await findRun('review-reminders', (r) => r.file.state === 'failed')
    await invoke('pipeline:retryFrom', { ref: failed.ref, stepId: 'triage' })

    const run = await waitFor(failed.ref, (r) => r.waitingStepId === 'report')
    expect(stepStates(run)).toMatchObject({ prs: 'reused', triage: 'done' })
    expect(run.report?.shown[0].text).toContain('#44')
  }, 30_000)

  it('runs a routine now: sources at the same time, an agent, a script, the report', async () => {
    const ref = await invoke<RunRef>('pipeline:start', { routineId: 'ci-report' })

    const run = await waitFor(ref, (r) => r.waitingStepId === 'report')
    expect(stepStates(run)).toEqual({
      github: 'done',
      buildkite: 'reused',
      summarize: 'done',
      'file-ticket': 'done',
      'post-status': 'done',
      report: 'waiting'
    })
    expect(run.report?.changes).toHaveLength(2)
    expect(run.report?.warnings).toEqual(['Step "post-status" can write, but recorded no changes.'])
    expect(await invoke('pipeline:stepOutput', { ref, stepId: 'post-status' })).toContain('green')
  }, 30_000)

  it('approves a retro proposal: writes the prompt and commits it', async () => {
    const retro = await findRun('standup-notes', (r) => r.waitingStepId === 'retro-approve')
    await invoke('pipeline:approve', {
      ref: retro.ref,
      stepId: 'retro-approve',
      things: retro.things?.things
    })

    await waitFor(retro.ref, (r) => r.file.state === 'done')
    const draft = await readFile(join(demo.root, 'routines', 'standup-notes', 'draft.md'), 'utf8')
    expect(draft).toContain('under five lines')
    const log = await runGit(['log', '-1', '--format=%s'], demo.root)
    expect(log.stdout.trim()).toBe('Retro: improve standup-notes')
  }, 30_000)

  it('builds the files a new routine needs in the builder chat', async () => {
    const result = await invoke<BuilderSubmitResult>('builder:submit', {
      routineId: 'focus-time',
      isNew: true,
      askClaude: false,
      definition: RoutineDefinition.parse({
        title: 'Focus time',
        description: 'Reminds me to block focus time.',
        schedule: { days: ['mon'], time: '08:15' },
        steps: [
          { id: 'check', type: 'agent', prompt: 'check.md', ask: 'Look at my calendar.' },
          { id: 'tidy', type: 'script', run: 'tidy.sh', ask: 'Tidy up.' },
          { id: 'report', type: 'report' }
        ]
      })
    })
    expect(result.outcome).toBe('chat')

    const dir = join(demo.root, 'routines', 'focus-time')
    for (let i = 0; i < 200; i++) {
      if ((await stat(join(dir, 'tidy.sh')).catch(() => undefined)) !== undefined) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(await readFile(join(dir, 'check.md'), 'utf8')).toContain('demo builder')
    expect((await stat(join(dir, 'tidy.sh'))).mode & 0o111).not.toBe(0)
  }, 30_000)
})
