import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HerdrAgentStatus, HerdrFocus, HerdrPaneInfo } from '@shared/board'
import { SessionRegistry } from '../claude'
import { RepoRegistry } from '../git'
import { testContext, type TestContext } from '../testContext'
import { FakeHerdr } from './fakeHerdr'
import type { WirePane, WireSnapshot } from './protocol'
import { HerdrCollector, herdrSocketPath } from '.'

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'init.defaultBranch=main',
      ...args
    ],
    { cwd, stdio: 'ignore' }
  )
}

function pane(id: string, tab: string, cwd: string, extra: Partial<WirePane> = {}): WirePane {
  return {
    pane_id: id,
    workspace_id: id.split(':')[0],
    tab_id: tab,
    focused: false,
    cwd,
    foreground_cwd: cwd,
    agent: 'claude',
    agent_status: 'idle',
    terminal_title: null,
    agent_session: null,
    ...extra
  }
}

let dir: string
let repo: string
let worktree: string
let fake: FakeHerdr
let repos: RepoRegistry
let sessions: SessionRegistry
let collector: HerdrCollector
let ctx: TestContext

/** Two workspaces: w1 has a tab in the repo and a tab in a worktree; w2 is a plain folder. */
function snapshot(): WireSnapshot {
  return {
    workspaces: [
      { workspace_id: 'w1', label: 'app', active_tab_id: 'w1:t1', focused: true },
      { workspace_id: 'w2', label: 'home', active_tab_id: 'w2:t1', focused: false }
    ],
    tabs: [
      { tab_id: 'w1:t1', workspace_id: 'w1', label: 'ABC-101 onboarding', focused: true },
      { tab_id: 'w1:t2', workspace_id: 'w1', label: 'review', focused: false },
      { tab_id: 'w2:t1', workspace_id: 'w2', label: 'shell', focused: false }
    ],
    panes: [
      pane('w1:p1', 'w1:t1', join(repo, 'src'), {
        focused: true,
        terminal_title: '✳ XYZ-12 popup flicker',
        label: 'unit tests',
        agent_session: { value: 'session-1' }
      }),
      pane('w1:p2', 'w1:t1', repo),
      pane('w1:p3', 'w1:t2', worktree, { agent_status: 'working' }),
      pane('w2:p1', 'w2:t1', dir, { agent: null, agent_status: 'unknown' })
    ],
    layouts: [
      { tab_id: 'w1:t1', focused_pane_id: 'w1:p1' },
      { tab_id: 'w1:t2', focused_pane_id: 'w1:p3' },
      { tab_id: 'w2:t1', focused_pane_id: 'w2:p1' }
    ],
    focused_workspace_id: 'w1',
    focused_tab_id: 'w1:t1',
    focused_pane_id: 'w1:p1'
  }
}

function start(): void {
  collector = new HerdrCollector({
    repos,
    sessions,
    socketPath: () => fake.socketPath,
    retry: { firstMs: 20, maxMs: 80 },
    focusSettleMs: 10,
    resubscribeMs: 10
  })
  collector.start(ctx)
}

const focusPayloads = (): HerdrFocus[] => ctx.kinds('focus').map((e) => e.payload as HerdrFocus)

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'herdr-')))
  repo = join(dir, 'app')
  worktree = join(dir, 'app-wt')
  execFileSync('mkdir', ['-p', join(repo, 'src')])
  git(repo, 'init')
  git(repo, 'commit', '--allow-empty', '-m', 'first')
  git(repo, 'checkout', '-b', 'feature/ABC-101-onboarding')
  git(repo, 'worktree', 'add', '-b', 'fix/popup', worktree)
  fake = new FakeHerdr(join(dir, 'h.sock'), snapshot())
  repos = new RepoRegistry()
  sessions = new SessionRegistry()
  ctx = testContext()
})

afterEach(async () => {
  collector?.stop()
  await fake.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('the herdr input', () => {
  it('sends the focused pane once on start, with its repo, branch and keys', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    const [event] = ctx.kinds('focus')
    expect(event.source).toBe('herdr')
    expect(event.payload).toEqual({
      workspaceId: 'w1',
      workspaceLabel: 'app',
      tabId: 'w1:t1',
      tabLabel: 'ABC-101 onboarding',
      paneId: 'w1:p1',
      paneLabel: 'unit tests',
      cwd: join(repo, 'src'),
      repoPath: repo,
      branch: 'feature/ABC-101-onboarding',
      agent: 'claude',
      agentStatus: 'idle',
      title: '✳ XYZ-12 popup flicker',
      agentSessionId: 'session-1'
    })
    expect(event.keys).toEqual([
      'herdr-pane:w1:p1',
      `branch:${repo}@feature/ABC-101-onboarding`,
      'ticket:ABC-101',
      'ticket:XYZ-12'
    ])
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    // Every pane's repo goes to the registry, worktrees included, so git watches them.
    await vi.waitFor(() => expect(repos.list().sort()).toEqual([repo, worktree].sort()))
    expect(fake.latestSubscriptions()).toContainEqual({
      type: 'pane.agent_status_changed',
      pane_id: 'w1:p3'
    })
  })

  it('sends every pane before the first focus, and again when a pane opens', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    expect(ctx.events.map((event) => event.kind).slice(0, 2)).toEqual(['panes', 'focus'])
    const [first] = ctx.kinds('panes')
    expect(first.keys).toEqual([])
    const panes = (first.payload as { panes: HerdrPaneInfo[] }).panes
    expect(panes.map((info) => info.paneId).sort()).toEqual(['w1:p1', 'w1:p2', 'w1:p3', 'w2:p1'])
    expect(panes.find((info) => info.paneId === 'w1:p3')).toMatchObject({
      tabLabel: 'review',
      repoPath: worktree,
      branch: 'fix/popup'
    })

    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    fake.push('pane_created', { pane: pane('w1:p9', 'w1:t2', repo) })
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(2))
    const later = (ctx.kinds('panes')[1].payload as { panes: HerdrPaneInfo[] }).panes
    expect(later.map((info) => info.paneId)).toContain('w1:p9')
    // The Claude sessions input reads the transcript of each session in a pane.
    expect(sessions.list()).toEqual(['session-1'])
  })

  it('sends one focus for a burst of workspace, tab and pane focus events', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    fake.push('workspace_focused', { workspace_id: 'w1' })
    fake.push('tab_focused', { tab_id: 'w1:t2', workspace_id: 'w1' })
    fake.push('pane_focused', { pane_id: 'w1:p3', workspace_id: 'w1' })
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(2))
    const focus = focusPayloads()[1]
    expect(focus).toMatchObject({
      paneId: 'w1:p3',
      tabLabel: 'review',
      repoPath: worktree,
      branch: 'fix/popup',
      agentStatus: 'working'
    })
    // Another workspace: its active tab's focused pane, here a plain folder.
    fake.push('workspace_focused', { workspace_id: 'w2' })
    await vi.waitFor(() => expect(focusPayloads().at(-1)?.paneId).toBe('w2:p1'))
    expect(focusPayloads().at(-1)).toMatchObject({ repoPath: null, branch: null, agent: null })
    expect(focusPayloads().at(-1)?.agentStatus).toBeNull()
    // The same focus again sends nothing.
    fake.push('pane_focused', { pane_id: 'w2:p1', workspace_id: 'w2' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(ctx.kinds('focus')).toHaveLength(3)
  })

  it('sends agent status changes with the status before', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    fake.pushAgentStatus({ pane_id: 'w1:p3', workspace_id: 'w1' }, 'blocked')
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    const [event] = ctx.kinds('agent-status')
    expect(event.payload).toMatchObject({
      paneId: 'w1:p3',
      agentStatus: 'blocked',
      previous: 'working',
      branch: 'fix/popup'
    })
    expect(event.keys).toContain('herdr-pane:w1:p3')
    expect(event.keys).toContain(`branch:${worktree}@fix/popup`)
    // A pane update with the same status is no change.
    fake.push('pane_updated', {
      pane: pane('w1:p3', 'w1:t2', worktree, { agent_status: 'blocked' })
    })
    fake.pushAgentStatus({ pane_id: 'w1:p3', workspace_id: 'w1' }, 'done')
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(2))
    expect((ctx.kinds('agent-status')[1].payload as { previous: HerdrAgentStatus }).previous).toBe(
      'blocked'
    )
  })

  it('sends tab renames with ticket keys, and each closed pane once', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    fake.push('tab_renamed', { tab_id: 'w1:t2', workspace_id: 'w1', label: 'ABC-9 review' })
    fake.push('tab_renamed', { tab_id: 'w1:t2', workspace_id: 'w1', label: 'ABC-9 review' })
    fake.push('pane_closed', { pane_id: 'w1:p2', workspace_id: 'w1' })
    fake.push('tab_closed', { tab_id: 'w1:t1', workspace_id: 'w1' })
    await vi.waitFor(() => expect(ctx.kinds('pane-closed')).toHaveLength(2))
    expect(ctx.kinds('tab-renamed')).toHaveLength(1)
    expect(ctx.kinds('tab-renamed')[0]).toMatchObject({
      payload: { workspaceId: 'w1', tabId: 'w1:t2', label: 'ABC-9 review' },
      keys: ['ticket:ABC-9']
    })
    expect(ctx.kinds('pane-closed').map((e) => e.payload)).toEqual([
      { workspaceId: 'w1', tabId: 'w1:t1', paneId: 'w1:p2' },
      { workspaceId: 'w1', tabId: 'w1:t1', paneId: 'w1:p1' }
    ])
    expect(ctx.kinds('pane-closed')[1].keys).toEqual(['herdr-pane:w1:p1'])
  })

  it('subscribes again for a new pane, without missing its status changes', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    fake.push('pane_created', { pane: pane('w1:p9', 'w1:t2', repo, { agent_status: 'idle' }) })
    await vi.waitFor(() =>
      expect(fake.latestSubscriptions()).toContainEqual({
        type: 'pane.agent_status_changed',
        pane_id: 'w1:p9'
      })
    )
    await vi.waitFor(() => expect(fake.subscriberCount).toBe(1))
    fake.pushAgentStatus({ pane_id: 'w1:p9', workspace_id: 'w1' }, 'working')
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({
      paneId: 'w1:p9',
      previous: 'idle'
    })
    expect(collector.status().state).toBe('live')
  })

  it("says herdr isn't running, and connects once it starts", async () => {
    start()
    await vi.waitFor(() =>
      expect(collector.status()).toMatchObject({ state: 'off', message: "herdr isn't running" })
    )
    expect(ctx.events).toHaveLength(0)
    await fake.start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
  })

  it('takes a new snapshot after a reconnect and reports what changed meanwhile', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    const next = snapshot()
    next.panes = next.panes
      .filter((each) => each.pane_id !== 'w1:p2')
      .map((each) => (each.pane_id === 'w1:p3' ? { ...each, agent_status: 'done' } : each))
    next.tabs = next.tabs.map((tab) =>
      tab.tab_id === 'w1:t2' ? { ...tab, label: 'XYZ-7 review' } : tab
    )
    fake.snapshot = next
    fake.dropConnections()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(2))
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    expect(fake.methods.filter((method) => method === 'session.snapshot')).toHaveLength(2)
    expect(ctx.kinds('pane-closed').map((e) => (e.payload as { paneId: string }).paneId)).toEqual([
      'w1:p2'
    ])
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({
      paneId: 'w1:p3',
      agentStatus: 'done',
      previous: 'working'
    })
    expect(ctx.kinds('tab-renamed')[0].payload).toMatchObject({ label: 'XYZ-7 review' })
  })

  it('stops cleanly and sends nothing after', async () => {
    await fake.start()
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    collector.stop()
    const count = ctx.events.length
    fake.push('pane_focused', { pane_id: 'w1:p3', workspace_id: 'w1' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(ctx.events).toHaveLength(count)
    expect(collector.status().state).toBe('off')
  })
})

describe('herdrSocketPath', () => {
  it('finds the socket the way the herdr CLI does', () => {
    expect(herdrSocketPath({ HERDR_SOCKET_PATH: '/s/h.sock' }, '/home/me')).toBe('/s/h.sock')
    expect(herdrSocketPath({ XDG_CONFIG_HOME: '/cfg' }, '/home/me')).toBe('/cfg/herdr/herdr.sock')
    expect(herdrSocketPath({}, '/home/me')).toBe('/home/me/.config/herdr/herdr.sock')
  })
})
