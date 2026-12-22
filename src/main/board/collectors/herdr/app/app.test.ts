import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HerdrAgentStatus, HerdrFocus, HerdrPaneInfo } from '@shared/board'
import { systemClock, type Clock } from '../../../types'
import { SessionRegistry } from '../../claude'
import { RepoRegistry } from '../../git'
import { FrontmostApp } from '../../mac/frontmost'
import { testContext, type TestContext } from '../../testContext'
import { FakeHerdrApp } from './fakeHerdrApp'
import { parseCoreLine } from './protocol'
import { HERDR_APP_BUNDLE_ID, HERDR_APP_NOT_RUNNING, HerdrAppCollector } from '.'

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

let dir: string
let repo: string
let worktree: string
let app: FakeHerdrApp
let repos: RepoRegistry
let sessions: SessionRegistry
let frontmost: FrontmostApp
let collector: HerdrAppCollector
let ctx: TestContext
/** Each wait the input asked the clock for. */
let waits: number[]

function terminalLine(cell: { terminal: string; pane: string; status?: string; app?: string }): {
  terminal: string
  pane: string
  status: string | null
  app: string | null
  name: string | null
  sub_agents: never[]
} {
  return {
    name: null,
    sub_agents: [],
    status: null,
    app: null,
    ...cell
  }
}

/** Space s1 is the repo (tab one has Claude and a shell, tab two Claude in a worktree); s2 is a plain folder. */
function layout(): {
  spaces: {
    id: string
    name: string
    folder: string
    active: boolean
    tabs: { id: string; name: string | null; active: boolean; terminals: unknown[] }[]
  }[]
} {
  return {
    spaces: [
      {
        id: 's1',
        name: 'work',
        folder: repo,
        active: true,
        tabs: [
          {
            id: 'tb1',
            name: 'ABC-12 onboarding',
            active: true,
            terminals: [
              { ...terminalLine({ terminal: 't1', pane: 'p1' }), name: 'unit tests' },
              terminalLine({ terminal: 't2', pane: 'p2' })
            ]
          },
          {
            id: 'tb2',
            name: 'review',
            active: false,
            terminals: [terminalLine({ terminal: 't3', pane: 'p3' })]
          }
        ]
      },
      {
        id: 's2',
        name: 'home',
        folder: dir,
        active: false,
        tabs: [
          {
            id: 'tb3',
            name: null,
            active: true,
            terminals: [terminalLine({ terminal: 't4', pane: 'p4' })]
          }
        ]
      }
    ]
  }
}

function core(
  address: string,
  extra: {
    status?: { app: string; state: string } | null
    cwd?: string
    title?: string | null
    labels?: Record<string, string>
    state?: string
  } = {}
): unknown {
  return {
    address,
    state: extra.state ?? 'live',
    cwd: extra.cwd ?? dir,
    title: extra.title ?? null,
    status: extra.status ?? null,
    foreground: { argv: ['zsh'], cwd: extra.cwd ?? dir, name: 'zsh', pid: 1 },
    labels: { 'herdr.space': 's1', 'herdr.tab': 'tb1', ...extra.labels },
    keep: true
  }
}

function terminals(): unknown[] {
  return [
    core('t1', {
      status: { app: 'claude-code', state: 'idle' },
      cwd: join(repo, 'src'),
      title: '✳ XYZ-3 popup flicker',
      labels: { 'claude.session': 'session-1', 'claude.cwd': repo }
    }),
    // Claude ran here once: its labels stayed behind.
    core('t2', { cwd: repo, labels: { 'claude.session': 'session-old' } }),
    core('t3', { status: { app: 'claude-code', state: 'working' }, cwd: worktree }),
    core('t4', { cwd: dir }),
    core('t0', { state: 'finished' })
  ]
}

function start(options: { frontmost?: FrontmostApp | null } = {}): void {
  collector = new HerdrAppCollector({
    repos,
    sessions,
    frontmost: options.frontmost === null ? undefined : (options.frontmost ?? frontmost),
    cli: app,
    retry: { firstMs: 20, maxMs: 80 },
    focusPollMs: 10,
    layoutSettleMs: 5,
    layoutCheckMs: 60_000
  })
  collector.start(ctx)
}

const focusPayloads = (): HerdrFocus[] => ctx.kinds('focus').map((e) => e.payload as HerdrFocus)
const panesOf = (index: number): HerdrPaneInfo[] =>
  (ctx.kinds('panes')[index].payload as { panes: HerdrPaneInfo[] }).panes
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'herdr-app-')))
  repo = join(dir, 'app')
  worktree = join(dir, 'app-wt')
  execFileSync('mkdir', ['-p', join(repo, 'src')])
  git(repo, 'init')
  git(repo, 'commit', '--allow-empty', '-m', 'first')
  git(repo, 'checkout', '-b', 'feature/ABC-12-onboarding')
  git(repo, 'worktree', 'add', '-b', 'fix/popup', worktree)
  app = new FakeHerdrApp({
    layout: layout(),
    focus: { space: 's1', tab: 'tb1', focused_pane: 'p1', layout: 'main', errors: [] },
    terminals: terminals()
  })
  repos = new RepoRegistry()
  sessions = new SessionRegistry()
  frontmost = new FrontmostApp()
  frontmost.set('com.other.app')
  waits = []
  const clock: Clock = {
    ...systemClock,
    setTimeout: (callback, ms) => {
      waits.push(ms)
      return systemClock.setTimeout(callback, ms)
    }
  }
  ctx = testContext({ clock })
})

afterEach(async () => {
  collector?.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('the Herdr app input', () => {
  it('sends every pane, then the focused pane once on start', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    expect(ctx.events.map((event) => event.kind)).toEqual(['panes', 'focus'])
    expect(collector.status().state).toBe('live')

    const [event] = ctx.kinds('focus')
    expect(event.source).toBe('herdr')
    expect(event.payload).toEqual({
      workspaceId: 's1',
      workspaceLabel: 'work',
      tabId: 'tb1',
      tabLabel: 'ABC-12 onboarding',
      paneId: 'p1',
      paneLabel: 'unit tests',
      cwd: join(repo, 'src'),
      repoPath: repo,
      branch: 'feature/ABC-12-onboarding',
      agent: 'claude',
      agentStatus: 'idle',
      title: '✳ XYZ-3 popup flicker',
      agentSessionId: 'session-1'
    })
    expect(event.keys).toEqual([
      'herdr-pane:p1',
      `branch:${repo}@feature/ABC-12-onboarding`,
      'ticket:ABC-12',
      'ticket:XYZ-3'
    ])

    const panes = panesOf(0)
    expect(panes.map((info) => info.paneId)).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(panes.find((info) => info.paneId === 'p3')).toMatchObject({
      tabLabel: 'review',
      repoPath: worktree,
      branch: 'fix/popup',
      agent: 'claude',
      agentStatus: 'working'
    })
    expect(panes.find((info) => info.paneId === 'p4')).toMatchObject({
      workspaceLabel: 'home',
      tabLabel: null,
      agent: null,
      agentStatus: null
    })
    // Every pane's repo goes to the registry, worktrees included, so git watches them.
    await vi.waitFor(() => expect(repos.list().sort()).toEqual([repo, worktree].sort()))
    // Only sessions of a running Claude Code reach the Claude sessions input.
    expect(sessions.list()).toEqual(['session-1'])
  })

  it('ignores the Claude labels of a terminal Claude Code no longer runs in', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))
    expect(panesOf(0).find((info) => info.paneId === 'p2')).toMatchObject({
      agent: null,
      agentSessionId: null
    })

    app.push('labels', 't2', {
      labels: { 'claude.session': 'session-2', 'claude.cwd': join(repo, 'src') }
    })
    app.push('status', 't2', { status: { app: 'claude-code', state: 'working' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({
      paneId: 'p2',
      agent: 'claude',
      agentStatus: 'working',
      previous: null,
      agentSessionId: 'session-2'
    })
    expect(sessions.list()).toEqual(['session-1', 'session-2'])

    app.push('status', 't2', { status: null })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(2))
    expect(ctx.kinds('agent-status')[1].payload).toMatchObject({
      agent: null,
      agentStatus: null,
      previous: 'working',
      agentSessionId: null
    })
  })

  it('names each pane from its pane-name label, else the name the layout gives', async () => {
    app = new FakeHerdrApp({
      layout: layout(),
      focus: { space: 's1', tab: 'tb1', focused_pane: 'p1', layout: 'main', errors: [] },
      terminals: terminals().map((terminal) =>
        (terminal as { address: string }).address === 't3'
          ? core('t3', {
              status: { app: 'claude-code', state: 'working' },
              cwd: worktree,
              labels: { 'herdr.pane_name': ' Sync local branches ' }
            })
          : terminal
      )
    })
    start()
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))
    const named = (paneId: string): string | null =>
      panesOf(0).find((info) => info.paneId === paneId)?.paneLabel ?? null
    expect(named('p3')).toBe('Sync local branches')
    expect(named('p1')).toBe('unit tests')
    expect(named('p4')).toBeNull()

    app.push('labels', 't3', { labels: { 'herdr.pane_name': 'Rebase ABC-9' } })
    app.push('status', 't3', { status: { app: 'claude-code', state: 'done' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({ paneLabel: 'Rebase ABC-9' })
    expect(ctx.kinds('agent-status')[0].keys).toContain('ticket:ABC-9')

    // The label goes when the pane loses its name.
    app.push('labels', 't3', { labels: {} })
    app.push('status', 't3', { status: { app: 'claude-code', state: 'working' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(2))
    expect(ctx.kinds('agent-status')[1].payload).toMatchObject({ paneLabel: null })
  })

  it('keeps the session of a parked Claude, with no agent, and its name without the sleep sign', async () => {
    app = new FakeHerdrApp({
      layout: layout(),
      focus: { space: 's1', tab: 'tb1', focused_pane: 'p1', layout: 'main', errors: [] },
      terminals: terminals().map((terminal) =>
        (terminal as { address: string }).address === 't3'
          ? core('t3', {
              status: { app: 'claude-parked', state: 'idle' },
              cwd: worktree,
              labels: {
                'claude.session': 'session-3',
                'claude.parked': '1',
                'herdr.pane_name': '💤 Rebase ABC-9'
              }
            })
          : terminal
      )
    })
    start()
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    expect(panesOf(0).find((info) => info.paneId === 'p3')).toMatchObject({
      agent: null,
      agentStatus: null,
      agentSessionId: 'session-3',
      paneLabel: 'Rebase ABC-9'
    })
  })

  it('sends the panes again when a session or name arrives after the status it goes with', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(1))

    app.push('status', 't3', { status: { app: 'claude-parked', state: 'idle' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({ agentSessionId: null })

    app.push('labels', 't3', {
      labels: { 'claude.session': 'session-3', 'herdr.pane_name': '💤 Rebase ABC-9' }
    })
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(2))
    expect(panesOf(1).find((info) => info.paneId === 'p3')).toMatchObject({
      agent: null,
      agentSessionId: 'session-3',
      paneLabel: 'Rebase ABC-9'
    })

    // Nothing new: no more events.
    app.push('labels', 't3', {
      labels: { 'claude.session': 'session-3', 'herdr.pane_name': '💤 Rebase ABC-9' }
    })
    await pause(30)
    expect(ctx.kinds('panes')).toHaveLength(2)
  })

  it('sends agent status changes with the status before', async () => {
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    app.push('status', 't3', { status: { app: 'claude-code', state: 'blocked' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(1))
    const [event] = ctx.kinds('agent-status')
    expect(event.payload).toMatchObject({
      paneId: 'p3',
      agentStatus: 'blocked',
      previous: 'working',
      branch: 'fix/popup'
    })
    expect(event.keys).toContain('herdr-pane:p3')
    expect(event.keys).toContain(`branch:${worktree}@fix/popup`)

    // The same status again, a title and a heartbeat are no status change.
    app.push('status', 't3', { status: { app: 'claude-code', state: 'blocked' } })
    app.push('title', 't3', { title: 'ABC-77 review' })
    app.stream().line({ jsonrpc: '2.0', method: 'heartbeat', params: { seq: 9 } })
    app.push('status', 't3', { status: { app: 'claude-code', state: 'done' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(2))
    const second = ctx.kinds('agent-status')[1]
    expect((second.payload as { previous: HerdrAgentStatus }).previous).toBe('blocked')
    expect(second.payload).toMatchObject({ agentStatus: 'done', title: 'ABC-77 review' })
    expect(second.keys).toContain('ticket:ABC-77')

    app.push('status', 't3', { status: { app: 'claude-code', state: 'error' } })
    await vi.waitFor(() => expect(ctx.kinds('agent-status')).toHaveLength(3))
    expect(ctx.kinds('agent-status')[2].payload).toMatchObject({ agentStatus: 'unknown' })
  })

  it('reads the layout again when the app says its spaces or tabs changed', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    const next = layout()
    next.spaces[0].tabs[1].name = 'ABC-9 review'
    next.spaces[0].tabs[0].terminals = [next.spaces[0].tabs[0].terminals[0]]
    next.spaces[1].tabs[0].terminals.push(terminalLine({ terminal: 't5', pane: 'p5' }))
    app.layout = next

    // Another document changing is no reason to read it.
    app.push('doc', null, { name: 'something-else' })
    await pause(30)
    expect(app.count('ls')).toBe(1)

    app.push('doc', null, { name: 'herdr-app' })
    app.push('doc', null, { name: 'herdr-app' })
    await vi.waitFor(() => expect(ctx.kinds('pane-closed')).toHaveLength(1))
    expect(ctx.kinds('pane-closed')[0]).toMatchObject({
      payload: { workspaceId: 's1', tabId: 'tb1', paneId: 'p2' },
      keys: ['herdr-pane:p2']
    })
    expect(ctx.kinds('tab-renamed')).toHaveLength(1)
    expect(ctx.kinds('tab-renamed')[0]).toMatchObject({
      payload: { workspaceId: 's1', tabId: 'tb2', label: 'ABC-9 review' },
      keys: ['ticket:ABC-9']
    })
    await vi.waitFor(() => expect(ctx.kinds('panes')).toHaveLength(2))
    expect(panesOf(1).map((info) => info.paneId)).toEqual(['p1', 'p3', 'p4', 'p5'])
    // A burst of changes is read once.
    expect(app.count('ls')).toBe(2)
  })

  it('closes the pane of a terminal that ends, once', async () => {
    start()
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    app.push('removed', 't4', {})
    app.push('finished', 't3', { exit_code: 0 })
    app.push('removed', 't4', {})
    await vi.waitFor(() => expect(ctx.kinds('pane-closed')).toHaveLength(2))
    expect(ctx.kinds('pane-closed').map((e) => e.payload)).toEqual([
      { workspaceId: 's2', tabId: 'tb3', paneId: 'p4' },
      { workspaceId: 's1', tabId: 'tb2', paneId: 'p3' }
    ])
    // The layout still lists them until the app catches up: they stay closed.
    app.push('doc', null, { name: 'herdr-app' })
    await vi.waitFor(() => expect(app.count('ls')).toBe(2))
    await pause(20)
    expect(ctx.kinds('pane-closed')).toHaveLength(2)
    expect(ctx.kinds('panes')).toHaveLength(1)
  })

  it('reads the focus only while the Herdr app is in front', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    await pause(40)
    // Once on start, and no more while another app is in front.
    expect(app.count('status')).toBe(1)

    app.focus = { space: 's1', tab: 'tb2', focused_pane: 'p3' }
    frontmost.set(HERDR_APP_BUNDLE_ID)
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(2))
    expect(focusPayloads()[1]).toMatchObject({
      paneId: 'p3',
      tabLabel: 'review',
      repoPath: worktree,
      agentStatus: 'working'
    })
    await vi.waitFor(() => expect(app.count('status')).toBeGreaterThan(4))
    // The same focus again sends nothing.
    expect(ctx.kinds('focus')).toHaveLength(2)

    // A new folder in the focused pane is a new focus.
    app.push('foreground', 't3', { cwd: repo, argv: ['zsh'] })
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(3))
    expect(focusPayloads()[2]).toMatchObject({ paneId: 'p3', cwd: repo, repoPath: repo })

    frontmost.set('com.other.app')
    await pause(20)
    const reads = app.count('status')
    await pause(40)
    expect(app.count('status')).toBe(reads)
  })

  it('reads the focus all along when nothing says which app is in front', async () => {
    start({ frontmost: null })
    await vi.waitFor(() => expect(app.count('status')).toBeGreaterThan(3))
  })

  it('reads the layout when the focus is on a pane it does not know yet', async () => {
    start({ frontmost: null })
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    const next = layout()
    next.spaces[1].tabs[0].terminals.push(terminalLine({ terminal: 't5', pane: 'p5' }))
    app.layout = next
    app.focus = { space: 's2', tab: 'tb3', focused_pane: 'p5' }
    await vi.waitFor(() => expect(focusPayloads().at(-1)?.paneId).toBe('p5'))
    expect(focusPayloads().at(-1)).toMatchObject({ workspaceLabel: 'home', cwd: dir })
  })

  it("says the app isn't running, waits longer each time, and connects once it runs", async () => {
    app.running = false
    start()
    await vi.waitFor(() => expect(app.count('ls')).toBeGreaterThanOrEqual(5))
    expect(collector.status()).toMatchObject({ state: 'off', message: HERDR_APP_NOT_RUNNING })
    expect(app.streams).toHaveLength(0)
    expect(waits.slice(0, 4)).toEqual([20, 40, 80, 80])
    expect(ctx.events).toHaveLength(0)

    app.running = true
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
  })

  it('starts hc events again when it stops, and reports what changed meanwhile', async () => {
    start()
    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(1))
    const first = app.stream()
    const next = terminals()
    next[2] = core('t3', { status: { app: 'claude-code', state: 'done' }, cwd: worktree })
    app.terminals = next
    first.exit('exited with code 1')
    expect(collector.status()).toMatchObject({ state: 'error' })
    expect(collector.status().message).toContain('hc events stopped')

    await vi.waitFor(() => expect(ctx.kinds('focus')).toHaveLength(2))
    expect(collector.status().state).toBe('live')
    expect(app.streams).toHaveLength(2)
    expect(waits).toContain(20)
    expect(ctx.kinds('agent-status')[0].payload).toMatchObject({
      paneId: 'p3',
      agentStatus: 'done',
      previous: 'working'
    })
    expect(ctx.kinds('panes')).toHaveLength(2)
  })

  it('stops hc events on stop and sends nothing after', async () => {
    start({ frontmost: null })
    await vi.waitFor(() => expect(collector.status().state).toBe('live'))
    const stream = app.stream()
    collector.stop()
    expect(stream.stopped).toBe(true)
    const count = ctx.events.length
    const reads = app.reads.length
    await pause(40)
    expect(ctx.events).toHaveLength(count)
    expect(app.reads).toHaveLength(reads)
    expect(collector.status().state).toBe('off')
  })
})

describe('reading hc events', () => {
  it('reads the snapshot, events and documents, and skips the rest', () => {
    expect(parseCoreLine('{"channel":null,"seq":3,"terminals":[]}')).toEqual({
      kind: 'snapshot',
      terminals: []
    })
    expect(
      parseCoreLine(
        '{"method":"event","params":{"type":"status","terminal":"t8","data":{"status":{"app":"claude-code","state":"working"}}}}'
      )
    ).toEqual({ kind: 'status', terminal: 't8', status: { app: 'claude-code', state: 'working' } })
    expect(
      parseCoreLine('{"method":"event","params":{"type":"doc","data":{"name":"herdr-app"}}}')
    ).toEqual({ kind: 'doc', name: 'herdr-app' })
    expect(parseCoreLine('{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":1}}')).toBeNull()
    expect(
      parseCoreLine('{"method":"event","params":{"type":"size","terminal":"t8","data":{}}}')
    ).toBeNull()
    expect(parseCoreLine('not json')).toBeNull()
  })
})
