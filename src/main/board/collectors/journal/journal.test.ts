import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// File events can be slow to arrive while the whole suite runs.
const waitFor = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5000 })
import type { JournalGoals } from '@shared/board'
import { FakeClock } from '../../testSupport'
import { testContext, type TestContext } from '../testContext'
import { JournalCollector, dailyNotePath, parseGoals, readGoals } from '.'

/** The shape of a daily note. */
const NOTE = `# Daily Goals

- Search | faster results page
\t- Cache the top queries
\t- Review the paging PR (search#512, Dave)
- Onboarding | fix the welcome email
- [ ] Login page flicker | fix (#330)
-
* Docs | update the setup guide

# What I did

- Not a goal

# For the near future

- tidy up the old settings page
`

const goalsOf = (ctx: TestContext): string[][] =>
  ctx.kinds('goals').map((event) => (event.payload as JournalGoals).goals)

let dir: string
let collector: JournalCollector
let ctx: TestContext

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'journal-')))
})

afterEach(async () => {
  collector?.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('parseGoals', () => {
  it('reads the top-level bullets of the Daily Goals section only', () => {
    expect(parseGoals(NOTE)).toEqual([
      'Search | faster results page',
      'Onboarding | fix the welcome email',
      'Login page flicker | fix (#330)',
      'Docs | update the setup guide'
    ])
  })

  it('reads the bullets under each goal as its points', () => {
    expect(readGoals(NOTE).points).toEqual({
      'Search | faster results page': [
        'Cache the top queries',
        'Review the paging PR (search#512, Dave)'
      ]
    })
  })

  it('is empty without the section', () => {
    expect(parseGoals('# What I did\n\n- stuff\n')).toEqual([])
    expect(parseGoals('')).toEqual([])
  })
})

describe('dailyNotePath', () => {
  it('is <folder>/<Month>/<DD-MM-YY>.md in local time', () => {
    expect(dailyNotePath('/notes', new Date(2026, 10, 6, 9))).toEqual({
      monthFolder: '/notes/November',
      filePath: '/notes/November/06-11-26.md'
    })
  })
})

describe('the journal input', () => {
  const today = new Date()
  const start = (options: { clock?: FakeClock } = {}): void => {
    ctx = testContext({ clock: options.clock, settings: { journalFolder: dir } })
    collector = new JournalCollector({ settleMs: 20 })
    collector.start(ctx)
  }

  it("sends today's goals on start and on each change, skipping repeats", async () => {
    const { monthFolder, filePath } = dailyNotePath(dir, today)
    await mkdir(monthFolder)
    await writeFile(filePath, NOTE)
    start()
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(1))
    expect(ctx.kinds('goals')[0]).toMatchObject({ source: 'journal', keys: [] })
    expect((ctx.kinds('goals')[0].payload as JournalGoals).filePath).toBe(filePath)
    expect(goalsOf(ctx)[0]).toHaveLength(4)
    expect(collector.status()).toMatchObject({ state: 'live', message: '4 goals today' })

    // Only the other sections change: no new goals.
    await writeFile(filePath, `${NOTE}\n- more near future\n`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(ctx.kinds('goals')).toHaveLength(1)

    await writeFile(filePath, '# Daily Goals\n\n- Just one thing\n')
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(2))
    expect(goalsOf(ctx)[1]).toEqual(['Just one thing'])

    await writeFile(filePath, '# Daily Goals\n\n')
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(3))
    expect(goalsOf(ctx)[2]).toEqual([])
    expect(collector.status().message).toMatch(/^No goals yet/)
  })

  it('sends goals I add back as a new event, so the Board sees them again', async () => {
    const { monthFolder, filePath } = dailyNotePath(dir, today)
    await mkdir(monthFolder)
    await writeFile(filePath, '# Daily Goals\n\n- A\n- B\n')
    start()
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(1))
    await writeFile(filePath, '# Daily Goals\n\n- A\n')
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(2))
    await writeFile(filePath, '# Daily Goals\n\n- A\n- B\n')
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(3))

    expect(goalsOf(ctx)).toEqual([['A', 'B'], ['A'], ['A', 'B']])
    const ids = ctx.kinds('goals').map((event) => event.id)
    expect(new Set(ids).size).toBe(3)
  })

  it('sends nothing while the note does not exist', async () => {
    const { monthFolder } = dailyNotePath(dir, today)
    await mkdir(monthFolder)
    start()
    await waitFor(() => expect(collector.status().message).toMatch(/^No goals yet/))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(ctx.kinds('goals')).toEqual([])
  })

  it('waits for the note, and for the month folder, to be made', async () => {
    const { monthFolder, filePath } = dailyNotePath(dir, today)
    // macOS can miss a write in a folder made a moment ago; the safety check then finds it.
    ctx = testContext({ settings: { journalFolder: dir } })
    collector = new JournalCollector({ settleMs: 20, checkMs: 500 })
    collector.start(ctx)
    await waitFor(() => expect(collector.status().message).toMatch(/^No goals yet/))
    await mkdir(monthFolder)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await writeFile(filePath, NOTE)
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(1))
  })

  it('needs setup when the journal folder is missing, and follows the setting', async () => {
    ctx = testContext({ settings: { journalFolder: join(dir, 'nope') } })
    collector = new JournalCollector({ settleMs: 20 })
    collector.start(ctx)
    expect(collector.status().state).toBe('needs-setup')
    const { monthFolder, filePath } = dailyNotePath(dir, today)
    await mkdir(monthFolder)
    await writeFile(filePath, NOTE)
    ctx.setSettings({ journalFolder: dir })
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(1))
    expect(collector.status().state).toBe('live')
  })

  it('needs setup and reads nothing while the journal folder is empty', async () => {
    ctx = testContext({ settings: { journalFolder: '' } })
    collector = new JournalCollector({ settleMs: 20 })
    collector.start(ctx)
    expect(collector.status()).toMatchObject({
      state: 'needs-setup',
      message: 'Set a journal folder in Board settings'
    })
    const { monthFolder, filePath } = dailyNotePath(dir, today)
    await mkdir(monthFolder)
    await writeFile(filePath, NOTE)
    ctx.setSettings({ journalFolder: dir })
    await waitFor(() => expect(ctx.kinds('goals')).toHaveLength(1))
    expect(collector.status().state).toBe('live')
  })

  it('moves to the next day at midnight', async () => {
    const clock = new FakeClock(new Date(2026, 10, 26, 23, 59, 0).getTime())
    await mkdir(join(dir, 'November'))
    await writeFile(join(dir, 'November', '26-11-26.md'), '# Daily Goals\n\n- Today\n')
    await writeFile(join(dir, 'November', '27-11-26.md'), '# Daily Goals\n\n- Tomorrow\n')
    start({ clock })
    await waitFor(() => expect(goalsOf(ctx)).toEqual([['Today']]))
    clock.advance(2 * 60_000)
    await waitFor(() => expect(goalsOf(ctx)).toEqual([['Today'], ['Tomorrow']]))
    expect((ctx.kinds('goals')[1].payload as JournalGoals).date).toBe('2026-11-27')
  })

  it('stops every watcher and timer', () => {
    const clock = new FakeClock(Date.now())
    start({ clock })
    collector.stop()
    expect(clock.pending).toBe(0)
  })
})
