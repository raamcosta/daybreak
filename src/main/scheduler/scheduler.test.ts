import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoutinesRepo } from '../routines'
import { Power, type PowerEvents } from '../power'
import { Scheduler, type RoutineRunner } from './scheduler'
import { SchedulerStore, schedulerStatePath } from './store'

beforeAll(() => {
  vi.stubEnv('TZ', 'Europe/London')
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com')
  vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

let root: string
let clock: Date
let repo: RoutinesRepo

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-scheduler-'))
  clock = local('2026-11-05 07:00')
  repo = new RoutinesRepo({ root, now: () => clock })
  await repo.ensure()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Local time, e.g. "2026-11-05 08:00". 2026-11-05 is a Thursday. */
function local(text: string): Date {
  const [date, time] = text.split(' ')
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  return new Date(y, m - 1, d, hh, mm)
}

/** Writes a routine and saves it, as the builder does. `draft`: written by the form, not saved yet. */
async function addRoutine(
  id: string,
  frontmatter: {
    missedRuns?: 'each' | 'latest'
    paused?: boolean
    draft?: boolean
    schedule?: string[]
  } = {}
): Promise<void> {
  const dir = join(root, 'routines', id)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'routine.md'),
    [
      '---',
      `title: ${id}`,
      'description: test',
      'schedule:',
      ...(frontmatter.schedule ?? ['  days: [mon, tue, wed, thu, fri]', '  time: "08:00"']),
      `missedRuns: ${frontmatter.missedRuns ?? 'latest'}`,
      `paused: ${frontmatter.paused ?? false}`,
      'steps:',
      '  - { id: report, type: report }',
      '---',
      ''
    ].join('\n')
  )
  if (!frontmatter.draft) await repo.commitDefinitions(`Add ${id}`)
}

/** Records the runs it is asked to start. */
class FakeRunner implements RoutineRunner {
  calls: string[] = []
  fail = new Set<string>()

  async startScheduledRun(routineId: string, forDate: string): Promise<void> {
    this.calls.push(`${routineId}@${forDate}`)
    if (this.fail.has(`${routineId}@${forDate}`)) throw new Error('could not start')
  }
}

class FakeWake implements PowerEvents {
  listeners: Record<string, (() => void)[]> = {}
  on(event: string, listener: () => void): void {
    ;(this.listeners[event] ??= []).push(listener)
  }
  emit(event: string): void {
    for (const listener of this.listeners[event] ?? []) listener()
  }
}

interface Harness {
  scheduler: Scheduler
  runner: FakeRunner
  wake: FakeWake
  store: SchedulerStore
  interval: () => void
  logs: string[]
}

async function harness(runner = new FakeRunner()): Promise<Harness> {
  const store = new SchedulerStore(schedulerStatePath(root))
  await store.load()
  const wake = new FakeWake()
  const logs: string[] = []
  let interval: () => void = () => undefined
  const scheduler = new Scheduler({
    repo,
    runner,
    store,
    now: () => clock,
    timers: {
      setInterval: (callback, ms) => {
        expect(ms).toBe(60_000)
        interval = callback
        return 1
      },
      clearInterval: () => undefined
    },
    power: new Power(wake, () => clock.getTime(), {
      setTimeout: () => undefined,
      clearTimeout: () => undefined
    }),
    retryAfterMinutes: 30,
    log: (message) => logs.push(message)
  })
  return { scheduler, runner, wake, store, interval: () => interval(), logs }
}

async function settle(scheduler: Scheduler): Promise<void> {
  await scheduler.tick()
}

async function savedState(): Promise<unknown> {
  return JSON.parse(await readFile(schedulerStatePath(root), 'utf8'))
}

describe('status', () => {
  it('gives each routine its last finished period and next run', async () => {
    await addRoutine('journal')
    await addRoutine('standup', { paused: true })
    const h = await harness()
    clock = local('2026-11-05 09:00')
    await settle(h.scheduler)

    expect(await h.scheduler.status()).toEqual({
      routines: {
        journal: {
          lastPeriod: '2026-11-05',
          nextRunAt: local('2026-11-06 08:00').toISOString()
        },
        standup: { lastPeriod: undefined, nextRunAt: undefined }
      }
    })
  })
})

describe('running due routines', () => {
  it('ticks on start, every minute and on wake', async () => {
    await addRoutine('journal')
    const h = await harness()
    h.scheduler.start()
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([])

    clock = local('2026-11-05 08:00')
    h.interval()
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-05'])

    clock = local('2026-11-06 09:00')
    h.wake.emit('resume')
    await settle(h.scheduler)
    clock = local('2026-11-09 09:00')
    h.wake.emit('unlock-screen')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([
      'journal@2026-11-05',
      'journal@2026-11-06',
      'journal@2026-11-09'
    ])
  })

  it('starts nothing while the Mac sleeps, and starts the run when it wakes', async () => {
    await addRoutine('journal')
    clock = local('2026-11-04 09:00')
    const h = await harness()
    h.scheduler.start()
    await settle(h.scheduler)
    h.wake.emit('suspend')

    // The minute timer also fires in the short wakes while the lid is closed.
    clock = local('2026-11-05 08:18')
    h.interval()
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-04'])

    clock = local('2026-11-05 09:52')
    h.wake.emit('resume')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-04', 'journal@2026-11-05'])
  })

  it('runs on start when a run is already due', async () => {
    await addRoutine('journal')
    clock = local('2026-11-05 09:00')
    const h = await harness()
    h.scheduler.start()
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-05'])
  })

  it('records the days it started in the git-ignored state file and does not run them again', async () => {
    await addRoutine('journal')
    clock = local('2026-11-05 09:00')
    const first = await harness()
    await settle(first.scheduler)
    expect(await savedState()).toEqual({ lastCompleted: { journal: '2026-11-05' } })
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toContain('.daybreak/')

    const restarted = await harness()
    await settle(restarted.scheduler)
    expect(restarted.runner.calls).toEqual([])
  })

  it('catches up each missed weekday, oldest first, after the Mac slept', async () => {
    await addRoutine('journal', { missedRuns: 'each' })
    await addRoutine('status', { missedRuns: 'latest' })
    clock = local('2026-11-04 09:00')
    const h = await harness()
    await settle(h.scheduler)

    clock = local('2026-11-09 08:30')
    h.wake.emit('resume')
    await settle(h.scheduler)
    expect(h.runner.calls.slice(2)).toEqual([
      'journal@2026-11-05',
      'journal@2026-11-06',
      'journal@2026-11-09',
      'status@2026-11-09'
    ])
    expect(await savedState()).toMatchObject({
      lastCompleted: { journal: '2026-11-09', status: '2026-11-09' }
    })
  })

  it('catches up a monthly routine on the last day of short months, and knows its next run', async () => {
    const monthly = ['  monthDays: [30, 31]', '  time: "09:00"']
    await addRoutine('month-end', { missedRuns: 'each', schedule: monthly })
    await addRoutine('month-latest', { missedRuns: 'latest', schedule: monthly })
    clock = local('2027-01-31 10:00')
    const h = await harness()
    await settle(h.scheduler)

    clock = local('2027-03-30 12:00')
    h.wake.emit('resume')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([
      'month-end@2027-01-31',
      'month-latest@2027-01-31',
      'month-end@2027-02-28',
      'month-end@2027-03-30',
      'month-latest@2027-03-30'
    ])
    expect((await h.scheduler.status()).routines['month-end']).toEqual({
      lastPeriod: '2027-03-30',
      nextRunAt: local('2027-03-31 09:00').toISOString()
    })
  })

  it('never runs a draft that the form wrote but I have not saved, also after a restart', async () => {
    clock = local('2026-11-05 14:00')
    await addRoutine('journal', { draft: true })
    await repo.ensure()
    const { scheduler, runner } = await harness()

    await scheduler.tick()
    expect(runner.calls).toEqual([])
    expect((await scheduler.status()).routines.journal).toEqual({ draft: true })

    await repo.commitDefinitions('Save journal')
    await scheduler.tick()
    expect(runner.calls).toEqual(['journal@2026-11-05'])
  })

  it('never runs paused routines', async () => {
    await addRoutine('journal', { paused: true })
    clock = local('2026-11-05 09:00')
    const h = await harness()
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([])
  })

  it('does not record a run that could not start, stops the catch-up there, and retries after 30 minutes', async () => {
    await addRoutine('journal', { missedRuns: 'each' })
    clock = local('2026-11-04 09:00')
    const h = await harness()
    await settle(h.scheduler)

    clock = local('2026-11-06 09:00')
    h.runner.fail.add('journal@2026-11-05')
    await settle(h.scheduler)
    expect(h.runner.calls.slice(1)).toEqual(['journal@2026-11-05'])
    expect(await savedState()).toMatchObject({ lastCompleted: { journal: '2026-11-04' } })

    clock = local('2026-11-06 09:29')
    await settle(h.scheduler)
    expect(h.runner.calls).toHaveLength(2)

    h.runner.fail.clear()
    clock = local('2026-11-06 09:30')
    await settle(h.scheduler)
    expect(h.runner.calls.slice(2)).toEqual(['journal@2026-11-05', 'journal@2026-11-06'])
  })

  it('logs a run that could not start and saves nothing for it', async () => {
    await addRoutine('journal')
    clock = local('2026-11-05 09:00')
    const h = await harness()
    h.runner.fail.add('journal@2026-11-05')
    await settle(h.scheduler)
    expect(h.logs).toEqual(['Could not start journal for 2026-11-05'])
    await expect(readFile(schedulerStatePath(root), 'utf8')).rejects.toThrow(/ENOENT/)
  })
})

describe('routines I am editing', () => {
  it('holds a due run while the routine has unsaved changes, and runs it after I save', async () => {
    await addRoutine('journal')
    clock = local('2026-11-05 09:00')
    await writeFile(join(root, 'routines', 'journal', 'draft.md'), 'Half done.')
    const h = await harness()

    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([])
    expect((await h.scheduler.status()).routines.journal).toEqual({
      lastPeriod: undefined,
      nextRunAt: undefined,
      editing: true,
      held: true
    })
    await expect(readFile(schedulerStatePath(root), 'utf8')).rejects.toThrow(/ENOENT/)

    await repo.commitDefinitions('Save journal')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-05'])
    expect((await h.scheduler.status()).routines.journal).toEqual({
      lastPeriod: '2026-11-05',
      nextRunAt: local('2026-11-06 08:00').toISOString()
    })
  })

  it('holds a routine whose source has unsaved changes, and runs it after I discard them', async () => {
    await mkdir(join(root, 'sources', 'github'), { recursive: true })
    await writeFile(
      join(root, 'sources', 'github', 'source.md'),
      '---\ntitle: GitHub\ndescription: x\nperiod: day\ntools: []\n---\nCollect.\n'
    )
    await addRoutine('journal')
    const routineMd = join(root, 'routines', 'journal', 'routine.md')
    const text = await readFile(routineMd, 'utf8')
    await writeFile(
      routineMd,
      text.replace(
        '  - { id: report, type: report }',
        '  - { id: collect, type: source, sources: [github] }\n  - { id: report, type: report }'
      )
    )
    await repo.commitDefinitions('Read github')
    await writeFile(
      join(root, 'sources', 'github', 'source.md'),
      '---\ntitle: GitHub\ndescription: x\nperiod: week\ntools: []\n---\nCollect.\n'
    )
    clock = local('2026-11-05 07:00')
    const h = await harness()
    await settle(h.scheduler)
    expect((await h.scheduler.status()).routines.journal).toMatchObject({
      editing: true,
      nextRunAt: local('2026-11-05 08:00').toISOString()
    })
    expect((await h.scheduler.status()).routines.journal.held).toBeUndefined()

    clock = local('2026-11-05 09:00')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual([])
    expect((await h.scheduler.status()).routines.journal).toMatchObject({ held: true })

    expect(await repo.discardDefinition('source', 'github')).toBe('restored')
    await settle(h.scheduler)
    expect(h.runner.calls).toEqual(['journal@2026-11-05'])
  })
})
