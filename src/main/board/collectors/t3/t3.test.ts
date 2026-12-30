import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HerdrPaneInfo } from '@shared/board'
import { FAKE_T3_PATH, FakeT3 } from '../../../terminal/fakeT3'
import type { Clock } from '../../types'
import { SessionRegistry } from '../claude'
import { RepoRegistry } from '../git'
import { FrontmostApp } from '../mac/frontmost'
import { testContext, type TestContext } from '../testContext'
import type { T3Thread } from '../../../terminal/t3Cli'
import { T3_BUNDLE_ID, T3_NO_PROJECTS, T3Collector, statusOf, threadInTitle } from '.'

let dir: string
let project: string
let sessionsDir: string
let t3: FakeT3
let projects: string[]
let sessions: SessionRegistry
let frontmost: FrontmostApp
let collector: T3Collector
let ctx: TestContext
let polls: (() => void)[]

/** Every interval runs only when the test says. */
const manualClock: Clock = {
  now: () => 1_000,
  setTimeout: () => null,
  clearTimeout: () => {},
  setInterval: (callback) => {
    polls.push(callback)
    return polls.length
  },
  clearInterval: () => {}
}

const SESSION = '5e55a000-0000-4000-8000-000000000000'

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-t3-')))
  project = join(dir, 'app')
  sessionsDir = join(dir, 't3-sessions')
  await mkdir(project)
  await mkdir(sessionsDir)
  t3 = new FakeT3()
  projects = [project]
  sessions = new SessionRegistry()
  frontmost = new FrontmostApp()
  polls = []
  collector = new T3Collector({
    t3: { run: t3.run, t3Path: FAKE_T3_PATH, appName: 'T3', sessionsDir },
    projects: () => projects,
    repos: new RepoRegistry(),
    sessions,
    frontmost
  })
  ctx = testContext({ clock: manualClock })
})

afterEach(async () => {
  collector.stop()
  await rm(dir, { recursive: true, force: true })
})

async function poll(): Promise<void> {
  const before = t3.calls.length
  polls[0]()
  await vi.waitFor(() => expect(t3.calls.length).toBeGreaterThan(before))
  // Let the read finish what it sends.
  await new Promise((resolve) => setTimeout(resolve, 20))
}

function panesOf(event: { payload: unknown }): HerdrPaneInfo[] {
  return (event.payload as { panes: HerdrPaneInfo[] }).panes
}

describe('T3 Code input', () => {
  it('sends its threads as panes, with the Claude session of each, and leaves settled ones out', async () => {
    t3.add(project, {
      threadId: `import:claudeAgent:${SESSION}`,
      title: 'Mock server',
      status: 'completed'
    })
    t3.add(project, {
      threadId: 'mcp:started',
      title: 'Logs',
      status: 'running',
      group: { id: 'g1', name: 'SDK - logs' }
    })
    t3.add(project, { threadId: 'mcp:old', title: 'Old', settled: true })
    await writeFile(join(sessionsDir, 'mcp:started'), 'b1b2c3d4-0000-4000-8000-000000000001\n')

    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    const event = ctx.kinds('panes')[0]
    expect(event.source).toBe('herdr')
    expect(event.payload).toMatchObject({ host: 't3' })
    const panes = panesOf(event)
    expect(panes.map((pane) => [pane.paneId, pane.agentStatus, pane.agentSessionId])).toEqual([
      ['t3:mcp:started', 'working', 'b1b2c3d4-0000-4000-8000-000000000001'],
      [`t3:import:claudeAgent:${SESSION}`, 'done', SESSION]
    ])
    expect(panes[0]).toMatchObject({
      workspaceId: 't3:g1',
      workspaceLabel: 'SDK - logs',
      tabId: 't3:mcp:started',
      tabLabel: 'Logs',
      paneLabel: 'Logs',
      cwd: project,
      agent: 'claude'
    })
    expect(panes[1].workspaceLabel).toBe('app')
    // The Claude input reads the transcripts of these sessions.
    expect(sessions.list().sort()).toEqual(['b1b2c3d4-0000-4000-8000-000000000001', SESSION].sort())
    expect(collector.status().state).toBe('live')
  })

  it('sends a status change, a thread that waits for me, a new thread and a settled one', async () => {
    t3.add(project, { threadId: 'mcp:a', title: 'A', status: 'idle' })
    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    t3.update('mcp:a', { status: 'running' })
    await poll()
    expect(ctx.kinds('agent-status').map((event) => event.payload)).toMatchObject([
      { paneId: 't3:mcp:a', agentStatus: 'working', previous: 'idle' }
    ])
    // Only a status changed, so the list isn't sent again.
    expect(ctx.kinds('panes')).toHaveLength(1)

    t3.update('mcp:a', { waitingForInput: true })
    await poll()
    expect(ctx.kinds('agent-status').at(-1)?.payload).toMatchObject({ agentStatus: 'blocked' })

    t3.add(project, { threadId: 'mcp:b', title: 'B', status: 'running' })
    await poll()
    expect(ctx.kinds('agent-status').at(-1)?.payload).toMatchObject({
      paneId: 't3:mcp:b',
      previous: null
    })
    expect(panesOf(ctx.kinds('panes').at(-1)!)).toHaveLength(2)

    t3.update('mcp:a', { settled: true })
    await poll()
    expect(ctx.kinds('pane-closed').map((event) => event.payload)).toEqual([
      { workspaceId: 't3:proj1', tabId: 't3:mcp:a', paneId: 't3:mcp:a' }
    ])
    expect(panesOf(ctx.kinds('panes').at(-1)!).map((pane) => pane.paneId)).toEqual(['t3:mcp:b'])
  })

  it("sends the thread T3's window shows, while T3 Code is in front", async () => {
    t3.add(project, { threadId: 'mcp:a', title: 'Logs on the SDK' })
    t3.add(project, { threadId: 'mcp:b', title: 'Mock server' })
    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    frontmost.setWindow({ bundleId: 'com.other', title: 'app / Mock server' })
    expect(ctx.kinds('focus')).toHaveLength(0)
    frontmost.setWindow({ bundleId: T3_BUNDLE_ID, title: 'app / Mock server' })
    frontmost.setWindow({ bundleId: T3_BUNDLE_ID, title: 'app / Logs on the SDK' })
    expect(ctx.kinds('focus').map((event) => (event.payload as HerdrPaneInfo).paneId)).toEqual([
      't3:mcp:b',
      't3:mcp:a'
    ])
    expect(ctx.kinds('focus')[0].keys).toContain('herdr-pane:t3:mcp:b')
  })

  it('keeps its threads while T3 Code does not answer, and says so', async () => {
    t3.add(project, { threadId: 'mcp:a' })
    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    t3.down = true
    await poll()
    expect(collector.status()).toMatchObject({ state: 'off' })
    expect(collector.status().message).toContain('Could not reach')
    expect(ctx.kinds('pane-closed')).toHaveLength(0)

    t3.down = false
    await poll()
    expect(collector.status().state).toBe('live')
  })

  it('says when no T3 projects are set, and closes the threads when the last one goes', async () => {
    t3.add(project, { threadId: 'mcp:a' })
    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    projects = []
    await poll().catch(() => {})
    await vi.waitFor(() => expect(collector.status().message).toBe(T3_NO_PROJECTS))
    expect(ctx.kinds('pane-closed')).toHaveLength(1)
    expect(panesOf(ctx.kinds('panes').at(-1)!)).toEqual([])
  })
})

describe("T3's status words", () => {
  const thread = (status: string, waitingForInput = false): T3Thread =>
    ({
      threadId: 'a',
      projectId: 'p',
      title: null,
      link: '',
      status,
      settled: false,
      waitingForInput
    }) as T3Thread

  it('counts every step of a run as working, and a stopped run as done', () => {
    for (const word of ['queued', 'preparing', 'starting', 'running', 'waiting']) {
      expect(statusOf(thread(word))).toBe('working')
    }
    for (const word of ['completed', 'failed', 'cancelled', 'interrupted']) {
      expect(statusOf(thread(word))).toBe('done')
    }
    expect(statusOf(thread('idle'))).toBe('idle')
    expect(statusOf(thread('running', true))).toBe('blocked')
    expect(statusOf(thread('teleporting'))).toBe('unknown')
  })
})

describe('a renamed thread', () => {
  it('sends a tab rename with the thread and its session, and logs a status word once', async () => {
    t3.add(project, { threadId: `import:claudeAgent:${SESSION}`, title: 'Draft a reply' })
    const warnings: string[] = []
    ctx.log.warn = (message: string) => warnings.push(message)
    collector.start(ctx)
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    t3.update(`import:claudeAgent:${SESSION}`, {
      title: 'Reply to the partner',
      status: 'teleporting'
    })
    await poll()
    await poll()
    const [renamed] = ctx.kinds('tab-renamed')
    expect(renamed.payload).toEqual({
      workspaceId: 't3:proj1',
      tabId: `t3:import:claudeAgent:${SESSION}`,
      label: 'Reply to the partner'
    })
    expect(renamed.keys).toContain(`claude-session:${SESSION}`)
    expect(renamed.keys).toContain(`herdr-pane:t3:import:claudeAgent:${SESSION}`)
    expect(warnings.filter((message) => message.includes('teleporting'))).toHaveLength(1)
  })
})

describe('the thread in a T3 window title', () => {
  const pane = (paneId: string, paneLabel: string): HerdrPaneInfo =>
    ({ paneId, paneLabel }) as HerdrPaneInfo

  it('finds the one thread of that title, and none when two share it', () => {
    const panes = [
      pane('t3:a', 'Mock server'),
      pane('t3:b', 'Fix / logs'),
      pane('t3:c', 'Same'),
      pane('t3:d', 'Same')
    ]
    expect(threadInTitle('app / Mock server', panes)?.paneId).toBe('t3:a')
    expect(threadInTitle('app / Fix / logs', panes)?.paneId).toBe('t3:b')
    expect(threadInTitle('app / Same', panes)).toBeNull()
    expect(threadInTitle('T3 Code', panes)).toBeNull()
  })
})
