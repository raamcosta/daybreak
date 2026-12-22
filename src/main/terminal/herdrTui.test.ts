import { describe, expect, it } from 'vitest'
import { HerdrError } from './herdr'
import {
  herdrIsRunning,
  openClaudePane,
  openInTerminal,
  openNewTab,
  type TerminalDeps
} from './herdrTui'
import type { CommandRunner } from './commandRunner'
import { fakeRunner, type RecordedCall } from './testFixtures'

const HERDR = '/home/me/.local/bin/herdr'

const workspaceList = JSON.stringify({
  id: 'cli:workspace:list',
  result: {
    type: 'workspace_list',
    workspaces: [
      { workspace_id: 'w1', label: 'app', focused: true },
      { workspace_id: 'w4', label: 'routines', focused: false }
    ]
  }
})

const tabCreated = JSON.stringify({
  result: {
    type: 'tab_created',
    tab: { tab_id: 'w4:t7', workspace_id: 'w4', label: 'Daily note' },
    root_pane: { pane_id: 'w4:p12', tab_id: 'w4:t7' }
  }
})

const workspaceCreated = JSON.stringify({
  result: {
    type: 'workspace_created',
    workspace: { workspace_id: 'w9', label: 'chores' },
    tab: { tab_id: 'w9:t1' },
    root_pane: { pane_id: 'w9:p1' }
  }
})

const tabList = JSON.stringify({
  result: { type: 'tab_list', tabs: [{ tab_id: 'w4:t3', label: 'nightly ci' }] }
})

const paneList = JSON.stringify({
  result: {
    type: 'pane_list',
    panes: [
      { pane_id: 'w1:p1', tab_id: 'w1:t1', focused: true },
      { pane_id: 'w4:p5', tab_id: 'w4:t3', focused: false },
      { pane_id: 'w4:p6', tab_id: 'w4:t3', focused: true }
    ]
  }
})

const paneSplit = JSON.stringify({ result: { type: 'pane_info', pane: { pane_id: 'w4:p8' } } })

function herdrAnswers(call: RecordedCall): { stdout: string } | undefined {
  if (call.command !== HERDR) return undefined
  const [group, action] = call.args
  if (group === 'tab' && action === 'list') return { stdout: tabList }
  if (group === 'pane' && action === 'list') return { stdout: paneList }
  if (group === 'pane' && action === 'split') return { stdout: paneSplit }
  if (group === 'workspace' && action === 'list') return { stdout: workspaceList }
  if (group === 'workspace' && action === 'create') return { stdout: workspaceCreated }
  if (group === 'tab' && action === 'create') return { stdout: tabCreated }
  return undefined
}

function depsWith(run: TerminalDeps['run']): TerminalDeps {
  return {
    run,
    herdrPath: HERDR,
    shell: '/bin/zsh',
    terminalApp: 'Ghostty',
    defaultWorkspace: 'routines',
    workspaceFolders: {}
  }
}

function lines(calls: RecordedCall[]): string[][] {
  return calls.map((c) => [c.command, ...c.args])
}

describe('openInTerminal', () => {
  it('adds a tab to an existing workspace and resumes the session there', async () => {
    const run = fakeRunner(herdrAnswers)

    const result = await openInTerminal(
      {
        workspaceLabel: 'routines',
        tabName: 'Daily note',
        cwd: '/items/daily-note',
        sessionId: 'abc-123',
        firstMessage: 'Read /items/daily-note/context.md.'
      },
      depsWith(run)
    )

    expect(result).toEqual({ via: 'herdr', workspaceId: 'w4', tabId: 'w4:t7', paneId: 'w4:p12' })
    expect(lines(run.calls)).toEqual([
      [HERDR, 'workspace', 'list'],
      [HERDR, 'tab', 'list', '--workspace', 'w4'],
      [
        HERDR,
        'tab',
        'create',
        '--workspace',
        'w4',
        '--cwd',
        '/items/daily-note',
        '--label',
        'Daily note',
        '--no-focus'
      ],
      [
        HERDR,
        'pane',
        'run',
        'w4:p12',
        "claude --resume abc-123 'Read /items/daily-note/context.md.'"
      ],
      [HERDR, 'workspace', 'focus', 'w4'],
      [HERDR, 'tab', 'focus', 'w4:t7'],
      ['open', '-a', 'Ghostty']
    ])
  })

  it('reuses a tab with the same name: Claude starts in a new pane beside the focused one', async () => {
    const run = fakeRunner(herdrAnswers)

    const result = await openInTerminal(
      {
        workspaceLabel: 'routines',
        tabName: 'nightly ci',
        cwd: '/routines',
        folder: '/code/app',
        sessionId: 'abc-123',
        firstMessage: 'Hi'
      },
      depsWith(run)
    )

    expect(result).toEqual({ via: 'herdr', workspaceId: 'w4', tabId: 'w4:t3', paneId: 'w4:p8' })
    expect(lines(run.calls)).toEqual([
      [HERDR, 'workspace', 'list'],
      [HERDR, 'tab', 'list', '--workspace', 'w4'],
      [HERDR, 'pane', 'list', '--workspace', 'w4'],
      [HERDR, 'pane', 'split', 'w4:p6', '--direction', 'right', '--cwd', '/code/app', '--no-focus'],
      [
        HERDR,
        'pane',
        'run',
        'w4:p8',
        "cd '/routines' && claude --resume abc-123 --add-dir '/code/app' 'Hi'"
      ],
      [HERDR, 'workspace', 'focus', 'w4'],
      [HERDR, 'tab', 'focus', 'w4:t3'],
      ['open', '-a', 'Ghostty']
    ])
  })

  it('creates a missing workspace, names its first tab and starts a new session', async () => {
    const run = fakeRunner(herdrAnswers)

    const result = await openInTerminal(
      { workspaceLabel: 'chores', tabName: 'Builder', cwd: '/routines', firstMessage: 'Hello' },
      depsWith(run)
    )

    expect(result).toEqual({ via: 'herdr', workspaceId: 'w9', tabId: 'w9:t1', paneId: 'w9:p1' })
    expect(lines(run.calls)).toEqual([
      [HERDR, 'workspace', 'list'],
      [HERDR, 'workspace', 'create', '--label', 'chores', '--cwd', '/routines', '--no-focus'],
      [HERDR, 'tab', 'rename', 'w9:t1', 'Builder'],
      [HERDR, 'pane', 'run', 'w9:p1', "claude 'Hello'"],
      [HERDR, 'workspace', 'focus', 'w9'],
      [HERDR, 'tab', 'focus', 'w9:t1'],
      ['open', '-a', 'Ghostty']
    ])
  })

  it('opens a Ghostty window with the command when herdr is not running', async () => {
    const run = fakeRunner((call) =>
      call.command === HERDR ? { exitCode: 1, stderr: 'server not running' } : undefined
    )

    const result = await openInTerminal(
      {
        workspaceLabel: 'routines',
        tabName: 'x',
        cwd: '/items/my dir',
        sessionId: 's1',
        firstMessage: 'Hi'
      },
      depsWith(run)
    )

    expect(result).toEqual({ via: 'ghostty' })
    expect(lines(run.calls)).toEqual([
      [HERDR, 'workspace', 'list'],
      [
        'open',
        '-na',
        'Ghostty',
        '--args',
        '--working-directory=/items/my dir',
        '-e',
        '/bin/zsh',
        '-lc',
        "claude --resume s1 'Hi'; exec '/bin/zsh' -l"
      ]
    ])
  })

  it('falls back to Ghostty when herdr is not installed', async () => {
    const run = fakeRunner((call) =>
      call.command === HERDR ? { exitCode: 127, stderr: 'ENOENT' } : undefined
    )

    const result = await openInTerminal(
      { workspaceLabel: 'routines', tabName: 'x', cwd: '/tmp', firstMessage: 'Hi' },
      depsWith(run)
    )

    expect(result).toEqual({ via: 'ghostty' })
  })

  it('reports a herdr failure after herdr answered, without opening a second terminal', async () => {
    const run = fakeRunner((call) =>
      call.args[0] === 'tab' && call.args[1] === 'create'
        ? { exitCode: 1, stderr: 'no such workspace' }
        : herdrAnswers(call)
    )

    await expect(
      openInTerminal(
        { workspaceLabel: 'routines', tabName: 'x', cwd: '/tmp', firstMessage: 'Hi' },
        depsWith(run)
      )
    ).rejects.toThrow(HerdrError)
    expect(run.calls.some((c) => c.command === 'open')).toBe(false)
  })

  it('passes hostile names to herdr as single arguments and quotes the message', async () => {
    const run = fakeRunner(herdrAnswers)
    const hostile = `'; rm -rf ~ #"$(whoami)\``

    await openInTerminal(
      { workspaceLabel: hostile, tabName: hostile, cwd: hostile, firstMessage: hostile },
      depsWith(run)
    )

    const create = run.calls.find((c) => c.args[0] === 'workspace' && c.args[1] === 'create')
    expect(create?.args).toEqual([
      'workspace',
      'create',
      '--label',
      hostile,
      '--cwd',
      hostile,
      '--no-focus'
    ])
    const paneRun = run.calls.find((c) => c.args[0] === 'pane')
    expect(paneRun?.args[3]).toBe(`claude ''\\''; rm -rf ~ #"$(whoami)\`'`)
  })
})

describe('openNewTab', () => {
  it('makes a new tab every time, even when one has the same name', async () => {
    const run = fakeRunner(herdrAnswers)

    const pane = await openNewTab(
      { workspaceLabel: 'routines', tabName: 'nightly ci', cwd: '/routines', command: 'claude' },
      depsWith(run)
    )

    expect(pane).toEqual({ workspaceId: 'w4', tabId: 'w4:t7', paneId: 'w4:p12' })
    expect(lines(run.calls)).toEqual([
      [HERDR, 'workspace', 'list'],
      [
        HERDR,
        'tab',
        'create',
        '--workspace',
        'w4',
        '--cwd',
        '/routines',
        '--label',
        'nightly ci',
        '--no-focus'
      ],
      [HERDR, 'pane', 'run', 'w4:p12', 'claude'],
      [HERDR, 'workspace', 'focus', 'w4'],
      [HERDR, 'tab', 'focus', 'w4:t7'],
      ['open', '-a', 'Ghostty']
    ])
  })

  it('creates a missing workspace and names its first tab', async () => {
    const run = fakeRunner(herdrAnswers)

    const pane = await openNewTab(
      { workspaceLabel: 'chores', tabName: 'Note · execute', cwd: '/routines', command: 'claude' },
      depsWith(run)
    )

    expect(pane).toEqual({ workspaceId: 'w9', tabId: 'w9:t1', paneId: 'w9:p1' })
    expect(lines(run.calls).slice(1, 3)).toEqual([
      [HERDR, 'workspace', 'create', '--label', 'chores', '--cwd', '/routines', '--no-focus'],
      [HERDR, 'tab', 'rename', 'w9:t1', 'Note · execute']
    ])
  })

  it('fails instead of opening a plain terminal when herdr is not running', async () => {
    const run = fakeRunner(() => ({ exitCode: 1, stderr: 'no server' }))

    await expect(
      openNewTab(
        { workspaceLabel: 'routines', tabName: 'x', cwd: '/routines', command: 'claude' },
        depsWith(run)
      )
    ).rejects.toThrow(HerdrError)
    expect(run.calls.filter((c) => c.command === 'open')).toEqual([])
    expect(await herdrIsRunning(depsWith(run))).toBe(false)
  })
})

describe('openClaudePane', () => {
  const started = JSON.stringify({
    result: { agent: { agent_session: { value: 'session-9' } }, type: 'agent_started' }
  })
  const answers = (call: RecordedCall): { stdout: string } | undefined =>
    call.args[0] === 'agent' && call.args[1] === 'start' ? { stdout: started } : herdrAnswers(call)

  it('opens Claude in a new tab, types the draft without sending it, and focuses it', async () => {
    const run = fakeRunner(answers)

    const opened = await openClaudePane(
      { workspaceId: 'w4', tabId: null, tabName: 'Review PR', cwd: '/repo', draft: 'About\nit\n' },
      depsWith(run)
    )

    expect(opened).toEqual({
      workspaceId: 'w4',
      tabId: 'w4:t7',
      paneId: 'w4:p12',
      sessionId: 'session-9'
    })
    // Looking at the screen for Claude's input is not part of the order checked here.
    const calls = lines(run.calls).filter((call) => call[2] !== 'read')
    expect(calls[0]).toEqual([
      HERDR,
      'tab',
      'create',
      '--workspace',
      'w4',
      '--cwd',
      '/repo',
      '--label',
      'Review PR',
      '--no-focus'
    ])
    // The tab shows at once, before Claude is ready.
    expect(calls.slice(1, 4)).toEqual([
      [HERDR, 'workspace', 'focus', 'w4'],
      [HERDR, 'tab', 'focus', 'w4:t7'],
      ['open', '-a', 'Ghostty']
    ])
    expect(calls[4]).toEqual([
      HERDR,
      'agent',
      'start',
      expect.stringMatching(/^card-[a-z0-9]+$/),
      '--kind',
      'claude',
      '--pane',
      'w4:p12',
      '--timeout',
      '60000'
    ])
    expect(calls.slice(5)).toEqual([
      [HERDR, 'pane', 'send-text', 'w4:p12', 'About\nit\n'],
      [HERDR, 'agent', 'focus', calls[4][3]]
    ])
  })

  it('types the draft as soon as Claude shows its input, before herdr says it is ready', async () => {
    let ready = (): void => {}
    const startedLater = new Promise<void>((resolve) => (ready = resolve))
    const calls: string[] = []
    const screen = ' ▐▛███▛█   Claude Code v2\n────\n❯ '
    const run: CommandRunner = async (command, args) => {
      calls.push(args.slice(0, 2).join(' '))
      if (args[0] === 'agent' && args[1] === 'start') {
        await startedLater
        return { exitCode: 0, stdout: started, stderr: '' }
      }
      if (args[0] === 'pane' && args[1] === 'read') {
        const typed = calls.includes('pane send-text')
        return { exitCode: 0, stdout: typed ? `${screen}About it` : screen, stderr: '' }
      }
      if (args[0] === 'pane' && args[1] === 'send-text') ready()
      return { exitCode: 0, stdout: herdrAnswers({ command, args })?.stdout ?? '', stderr: '' }
    }

    await openClaudePane(
      { workspaceId: 'w4', tabId: null, tabName: 'Review PR', cwd: '/repo', draft: 'About it\n' },
      depsWith(run)
    )

    // Typed once, while the start still waited; then seen on screen, so not typed again.
    expect(calls.filter((call) => call === 'pane send-text')).toHaveLength(1)
    expect(calls.indexOf('pane send-text')).toBeLessThan(calls.indexOf('agent focus'))
  })

  it("waits for a new tab's shell to start before it starts Claude there", async () => {
    let tries = 0
    const busy = JSON.stringify({
      error: {
        code: 'agent_pane_busy',
        message: 'agent target pane w4:p12 is not an available shell'
      }
    })
    const run = fakeRunner((call) =>
      call.args[0] === 'agent' && call.args[1] === 'start' && tries++ === 0
        ? { exitCode: 1, stdout: busy }
        : answers(call)
    )

    const opened = await openClaudePane(
      { workspaceId: 'w4', tabId: null, tabName: 'Review PR', cwd: '/repo', draft: 'd' },
      depsWith(run)
    )

    expect(tries).toBe(2)
    expect(opened.sessionId).toBe('session-9')
    expect(lines(run.calls)).toContainEqual([HERDR, 'pane', 'send-text', 'w4:p12', 'd'])
  })

  it('splits the focused pane of the tab it was given', async () => {
    const run = fakeRunner(answers)

    const opened = await openClaudePane(
      { workspaceId: 'w4', tabId: 'w4:t3', tabName: 'x', cwd: '/repo', draft: 'd' },
      depsWith(run)
    )

    expect(opened.paneId).toBe('w4:p8')
    expect(lines(run.calls)[1]).toEqual([
      HERDR,
      'pane',
      'split',
      'w4:p6',
      '--direction',
      'right',
      '--cwd',
      '/repo',
      '--no-focus'
    ])
  })

  it('resumes a session in a new workspace, names the pane, and types nothing', async () => {
    const run = fakeRunner(answers)

    const opened = await openClaudePane(
      {
        workspaceId: null,
        workspaceLabel: 'chores',
        tabId: null,
        tabName: 'Analytics',
        paneName: 'review',
        cwd: '/repo',
        resume: 'session-9'
      },
      depsWith(run)
    )

    expect(opened).toEqual({
      workspaceId: 'w9',
      tabId: 'w9:t1',
      paneId: 'w9:p1',
      sessionId: 'session-9'
    })
    const calls = lines(run.calls)
    expect(calls).toContainEqual([
      HERDR,
      'workspace',
      'create',
      '--label',
      'chores',
      '--cwd',
      '/repo',
      '--no-focus'
    ])
    expect(calls).toContainEqual([HERDR, 'pane', 'rename', 'w9:p1', 'review'])
    const start = calls.find((call) => call[1] === 'agent' && call[2] === 'start')
    expect(start?.slice(-3)).toEqual(['--', '--resume', 'session-9'])
    expect(calls.filter((call) => call[2] === 'send-text' || call[2] === 'read')).toEqual([])
    expect(calls.at(-1)).toEqual([HERDR, 'agent', 'focus', start?.[3]])
  })

  it('refuses a session id that is not safe on a command line', async () => {
    const run = fakeRunner(answers)
    await expect(
      openClaudePane(
        { workspaceId: 'w4', tabId: null, tabName: 'x', cwd: '/repo', resume: '-rf; x' },
        depsWith(run)
      )
    ).rejects.toThrow('Invalid Claude session id')
    expect(run.calls).toEqual([])
  })
})
