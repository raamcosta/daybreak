import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FAKE_T3_PATH, FakeT3 } from './fakeT3'
import type { ClaudePaneOptions, Herdr } from './herdr'
import { t3Backend, withT3 } from './t3'

const SESSION = '5e55a000-0000-4000-8000-000000000000'

let dir: string
let project: string
let sessionsDir: string
let t3: FakeT3
let herdr: Herdr & { calls: string[] }
let router: Herdr

function fakeHerdr(): Herdr & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    defaultWorkspace: 'routines',
    workspaceFolders: {},
    isRunning: async () => true,
    openInTerminal: async () => {
      calls.push('openInTerminal')
      return { via: 'herdr', workspaceId: 'sp1', tabId: 'tb1', paneId: 'p1' }
    },
    openNewTab: async () => {
      calls.push('openNewTab')
      return { workspaceId: 'sp1', tabId: 'tb1', paneId: 'p1' }
    },
    openClaudePane: async (options) => {
      calls.push(`openClaudePane ${options.workspaceId} ${options.resume ?? ''}`)
      return { workspaceId: 'sp1', tabId: 'tb1', paneId: 'p9', sessionId: null }
    },
    paneExists: async (paneId) => {
      calls.push(`paneExists ${paneId}`)
      return true
    },
    focusTab: async (target) => {
      calls.push(`focusTab ${target.tabId}`)
    }
  }
}

function pane(overrides: Partial<ClaudePaneOptions>): ClaudePaneOptions {
  return { workspaceId: null, tabId: null, tabName: 'Fix the logs', cwd: project, ...overrides }
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-t3-')))
  project = join(dir, 'app')
  sessionsDir = join(dir, 't3-sessions')
  await mkdir(project)
  await mkdir(sessionsDir)
  t3 = new FakeT3()
  herdr = fakeHerdr()
  router = withT3(
    herdr,
    t3Backend({
      run: t3.run,
      t3Path: FAKE_T3_PATH,
      appName: 'T3 Code (Beta)',
      sessionsDir,
      projects: () => [project],
      sessionWaitMs: 1000,
      sessionPollMs: 10
    })
  )
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const opened = (): string[][] => t3.calls.filter((call) => call[0] === 'open')

describe('herdr with T3 Code next to it', () => {
  it('focuses a thread by opening its link in T3 Code, and a herdr tab in herdr', async () => {
    const thread = t3.add(project, { threadId: 'mcp:a' })
    await router.focusTab({ workspaceId: 't3:proj1', tabId: 't3:mcp:a' })
    expect(opened()).toEqual([['open', '-a', 'T3 Code (Beta)', thread.link]])

    await router.focusTab({ workspaceId: 'sp1', tabId: 'tb1' })
    expect(herdr.calls).toEqual(['focusTab tb1'])
  })

  it('says a settled or missing thread is gone, and asks herdr about its own panes', async () => {
    t3.add(project, { threadId: 'mcp:a' })
    t3.add(project, { threadId: 'mcp:b', settled: true })
    expect(await router.paneExists('t3:mcp:a')).toBe(true)
    expect(await router.paneExists('t3:mcp:b')).toBe(false)
    expect(await router.paneExists('t3:mcp:gone')).toBe(false)
    t3.down = true
    expect(await router.paneExists('t3:mcp:a')).toBe(false)
    expect(await router.paneExists('p1')).toBe(true)
    expect(herdr.calls).toEqual(['paneExists p1'])
  })

  it('starts new Claude work in a T3 project as a thread, with the newest thread model, and waits for its session', async () => {
    t3.add(project, { threadId: 'mcp:old' })
    t3.configs.set('mcp:old', { instanceId: 'claudeAgent', model: 'claude-opus-5-5' })
    const opening = router.openClaudePane(pane({ draft: 'Card: fix the logs' }))
    // The hook writes the session once Claude starts in the thread.
    await vi.waitFor(() => expect(t3.calls.some((call) => call[2] === 'start')).toBe(true))
    await writeFile(join(sessionsDir, 'mcp:new-1'), `${SESSION}\n`)
    const result = await opening

    expect(result).toEqual({
      workspaceId: 't3:proj1',
      tabId: 't3:mcp:new-1',
      paneId: 't3:mcp:new-1',
      sessionId: SESSION
    })
    const start = t3.calls.find((call) => call[2] === 'start')
    expect(start).toEqual([
      FAKE_T3_PATH,
      'thread',
      'start',
      project,
      'Card: fix the logs',
      '--title',
      'Fix the logs',
      '--json',
      '--provider',
      'claudeAgent',
      '--model',
      'claude-opus-5-5'
    ])
    expect(opened()).toHaveLength(1)
    expect(herdr.calls).toEqual([])
  })

  it('starts new work in a T3 folder in T3 even where herdr would have put it', async () => {
    const opening = router.openClaudePane(pane({ workspaceId: 'sp1', tabId: 'tb1', draft: 'x' }))
    await vi.waitFor(() => expect(t3.calls.some((call) => call[2] === 'start')).toBe(true))
    await writeFile(join(sessionsDir, 'mcp:new-1'), `${SESSION}\n`)
    expect(await opening).toMatchObject({ paneId: 't3:mcp:new-1' })
    expect(herdr.calls).toEqual([])
  })

  it('leaves new work outside the T3 projects, or with no draft, to herdr', async () => {
    const elsewhere = join(dir, 'elsewhere')
    await router.openClaudePane(pane({ cwd: elsewhere, draft: 'x' }))
    await router.openClaudePane(
      pane({ cwd: elsewhere, workspaceId: 'sp1', tabId: 'tb1', draft: 'x' })
    )
    await router.openClaudePane(pane({}))
    expect(herdr.calls).toEqual([
      'openClaudePane null ',
      'openClaudePane sp1 ',
      'openClaudePane null '
    ])
    expect(t3.calls.filter((call) => call[2] === 'start')).toEqual([])
  })

  it('resumes a session T3 has a thread for by showing the thread; otherwise herdr resumes it', async () => {
    const imported = t3.add(project, {
      threadId: `import:claudeAgent:${SESSION}`,
      settled: true
    })
    const started = t3.add(project, { threadId: 'mcp:s' })
    const other = 'c0ffee00-0000-4000-8000-000000000002'
    await writeFile(join(sessionsDir, 'mcp:s'), `${other}\n`)

    expect(await router.openClaudePane(pane({ resume: SESSION }))).toMatchObject({
      paneId: `t3:import:claudeAgent:${SESSION}`,
      sessionId: SESSION
    })
    await router.openClaudePane(pane({ workspaceId: 't3:proj1', resume: other }))
    expect(opened().map((call) => call[3])).toEqual([imported.link, started.link])

    await router.openClaudePane(pane({ resume: 'd00d0000-0000-4000-8000-000000000003' }))
    expect(herdr.calls).toEqual(['openClaudePane null d00d0000-0000-4000-8000-000000000003'])
  })

  it('runs routines in herdr', async () => {
    await router.openNewTab({
      workspaceLabel: 'routines',
      tabName: 'x',
      cwd: project,
      command: 'claude'
    })
    await router.openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'x',
      cwd: project,
      firstMessage: 'hi'
    })
    expect(herdr.calls).toEqual(['openNewTab', 'openInTerminal'])
  })
})
