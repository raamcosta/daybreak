import { describe, expect, it } from 'vitest'
import { HerdrError } from './herdr'
import { herdrApp, type HerdrAppDeps } from './herdrApp'
import { fakeRunner, type RecordedCall } from './testFixtures'

const APP = '/home/me/.local/bin/herdr-app'
const HC = '/home/me/.local/bin/hc'

const layout = JSON.stringify({
  spaces: [
    {
      id: 'spA',
      name: 'app',
      folder: '/code/app',
      active: true,
      tabs: [
        {
          id: 'tbA1',
          name: 'tab 1',
          active: true,
          terminals: [{ terminal: 't1', pane: 'pA1', status: 'idle', app: 'shell' }]
        }
      ]
    },
    {
      id: 'spR',
      name: 'routines',
      folder: '/routines',
      active: false,
      tabs: [
        {
          id: 'tbR1',
          name: 'nightly ci',
          active: true,
          terminals: [
            { terminal: 't2', pane: 'pR1', status: 'idle', app: 'shell' },
            { terminal: 't3', pane: 'pR2', status: 'working', app: 'claude-code' }
          ]
        },
        {
          id: 'tbR7',
          name: 'Daily note',
          active: false,
          terminals: [{ terminal: 't7', pane: 'pR7', status: null, app: null }]
        },
        {
          id: 'tbR9',
          name: null,
          active: false,
          terminals: [{ terminal: 't9', pane: 'pR9', status: null, app: null }]
        }
      ]
    }
  ],
  recent: []
})

const status = (focused: string): string =>
  JSON.stringify({ space: 'spR', tab: 'tbR1', focused_pane: focused, errors: [] })

const claudeRunning = (session: string | null, app: string | null = 'claude-code'): string =>
  JSON.stringify({
    address: 't9',
    labels: { 'herdr.space': 'spR', ...(session ? { 'claude.session': session } : {}) },
    status: app ? { app, state: 'working' } : null
  })

/** Answers like the app: a new tab is t7/pR7, a new space t9/pR9, a split t5/pR5. */
function appAnswers(call: RecordedCall): { stdout: string } | undefined {
  if (call.command === HC) return { stdout: claudeRunning('session-9') }
  if (call.command !== APP) return undefined
  const [verb, action] = call.args
  if (verb === 'ls') return { stdout: layout }
  if (verb === 'status') return { stdout: status('pR1') }
  if (action === 'tab.new')
    return { stdout: JSON.stringify({ space: 'spR', tab: 'tbR7', terminal: 't7' }) }
  if (action === 'space.new') {
    return { stdout: JSON.stringify({ space: 'spR', tab: 'tbR9', terminal: 't9' }) }
  }
  if (action === 'pane.split') return { stdout: JSON.stringify({ pane: 'pR5', terminal: 't5' }) }
  if (action === 'space.select' || action === 'tab.select') return { stdout: '{}' }
  return undefined
}

function depsWith(run: HerdrAppDeps['run'], extra: Partial<HerdrAppDeps> = {}): HerdrAppDeps {
  return {
    run,
    herdrAppPath: APP,
    hcPath: HC,
    appName: 'Herdr',
    shell: '/bin/zsh',
    terminalApp: 'Ghostty',
    defaultWorkspace: 'routines',
    workspaceFolders: {},
    sleep: async () => {},
    ...extra
  }
}

function lines(calls: RecordedCall[]): (string | object)[][] {
  return calls.map((c) =>
    c.command === APP && c.args[0] === 'do'
      ? [c.command, c.args[0], c.args[1], JSON.parse(c.args[2])]
      : [c.command, ...c.args]
  )
}

const focused = (space: string, tab: string): (string | object)[][] => [
  [APP, 'do', 'space.select', { id: space }],
  [APP, 'do', 'tab.select', { id: tab }],
  ['open', '-a', 'Herdr']
]

describe('openInTerminal', () => {
  it('adds a tab to an existing space and resumes the session there', async () => {
    const run = fakeRunner(appAnswers)

    const result = await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'Weekly note',
      cwd: '/items/daily-note',
      sessionId: 'abc-123',
      firstMessage: 'Read /items/daily-note/context.md.'
    })

    expect(result).toEqual({ via: 'herdr', workspaceId: 'spR', tabId: 'tbR7', paneId: 'pR7' })
    expect(lines(run.calls)).toEqual([
      [APP, 'ls'],
      [
        APP,
        'do',
        'tab.new',
        {
          space: 'spR',
          name: 'Weekly note',
          folder: '/items/daily-note',
          argv: [
            '/bin/zsh',
            '-lc',
            "cd '/items/daily-note' && exec claude --resume abc-123 'Read /items/daily-note/context.md.'"
          ],
          focus: false
        }
      ],
      // The reply names no pane, so it is looked up.
      [APP, 'ls'],
      ...focused('spR', 'tbR7')
    ])
  })

  it('reuses a tab with the same name: Claude starts in a new pane beside the focused one', async () => {
    const run = fakeRunner(appAnswers)

    const result = await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'nightly ci',
      cwd: '/routines',
      folder: '/code/app',
      sessionId: 'abc-123',
      firstMessage: 'Hi'
    })

    expect(result).toEqual({ via: 'herdr', workspaceId: 'spR', tabId: 'tbR1', paneId: 'pR5' })
    expect(lines(run.calls)).toEqual([
      [APP, 'ls'],
      [APP, 'status'],
      [
        APP,
        'do',
        'pane.split',
        {
          direction: 'right',
          pane: 'pR1',
          argv: [
            '/bin/zsh',
            '-lc',
            "cd '/routines' && exec claude --resume abc-123 --add-dir '/code/app' 'Hi'"
          ]
        }
      ],
      ...focused('spR', 'tbR1')
    ])
  })

  it("splits the tab's first pane when the focused pane is elsewhere", async () => {
    const run = fakeRunner((call) =>
      call.args[0] === 'status' ? { stdout: status('pA1') } : appAnswers(call)
    )

    await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'nightly ci',
      cwd: '/routines',
      firstMessage: 'Hi'
    })

    const split = lines(run.calls).find((call) => call[2] === 'pane.split')
    expect(split?.[3]).toMatchObject({ pane: 'pR1' })
  })

  it('creates a missing space with its first tab in one go', async () => {
    const run = fakeRunner(appAnswers)

    const result = await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'chores',
      tabName: 'Builder',
      cwd: '/routines',
      firstMessage: 'Hello'
    })

    expect(result).toEqual({ via: 'herdr', workspaceId: 'spR', tabId: 'tbR9', paneId: 'pR9' })
    expect(lines(run.calls)[1]).toEqual([
      APP,
      'do',
      'space.new',
      {
        name: 'chores',
        folder: '/routines',
        tab: 'Builder',
        argv: ['/bin/zsh', '-lc', "cd '/routines' && exec claude 'Hello'"],
        focus: false
      }
    ])
  })

  it('opens a terminal window with the command when Herdr is not running', async () => {
    const run = fakeRunner((call) =>
      call.command === APP ? { exitCode: 1, stdout: '{"error":"no window"}' } : undefined
    )

    const result = await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'x',
      cwd: '/items/my dir',
      folder: '/code/app',
      sessionId: 's1',
      firstMessage: 'Hi'
    })

    expect(result).toEqual({ via: 'ghostty' })
    expect(lines(run.calls)).toEqual([
      [APP, 'ls'],
      [
        'open',
        '-na',
        'Ghostty',
        '--args',
        '--working-directory=/items/my dir',
        '-e',
        '/bin/zsh',
        '-lc',
        "cd '/items/my dir' && claude --resume s1 --add-dir '/code/app' 'Hi'; exec '/bin/zsh' -l"
      ]
    ])
  })

  it("reports Herdr's own error once it answered, without opening a second terminal", async () => {
    const run = fakeRunner((call) =>
      call.args[1] === 'tab.new'
        ? { exitCode: 1, stdout: JSON.stringify({ error: 'no such space: spR' }) }
        : appAnswers(call)
    )

    const opening = herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: 'routines',
      tabName: 'x',
      cwd: '/tmp',
      firstMessage: 'Hi'
    })

    await expect(opening).rejects.toThrow(HerdrError)
    await expect(opening).rejects.toThrow('no such space: spR')
    expect(run.calls.some((c) => c.command === 'open')).toBe(false)
  })

  it('passes hostile names as JSON and quotes them for the shell', async () => {
    const run = fakeRunner(appAnswers)
    const hostile = `'; rm -rf ~ #"$(whoami)\``

    await herdrApp(depsWith(run)).openInTerminal({
      workspaceLabel: hostile,
      tabName: hostile,
      cwd: hostile,
      firstMessage: hostile
    })

    const create = run.calls.find((c) => c.args[1] === 'space.new')
    expect(create?.args).toHaveLength(3)
    const args = JSON.parse(create?.args[2] ?? '')
    expect(args).toMatchObject({ name: hostile, folder: hostile, tab: hostile })
    const quoted = `''\\''; rm -rf ~ #"$(whoami)\`'`
    expect(args.argv).toEqual(['/bin/zsh', '-lc', `cd ${quoted} && exec claude ${quoted}`])
  })
})

describe('openNewTab', () => {
  it('makes a new tab every time, even when one has the same name', async () => {
    const run = fakeRunner(appAnswers)

    const pane = await herdrApp(depsWith(run)).openNewTab({
      workspaceLabel: 'routines',
      tabName: 'nightly ci',
      cwd: '/routines',
      command: "claude 'it''s'"
    })

    expect(pane).toEqual({ workspaceId: 'spR', tabId: 'tbR7', paneId: 'pR7' })
    expect(lines(run.calls)).toEqual([
      [APP, 'ls'],
      [
        APP,
        'do',
        'tab.new',
        {
          space: 'spR',
          name: 'nightly ci',
          folder: '/routines',
          argv: ['/bin/zsh', '-lc', "claude 'it''s'"],
          focus: false
        }
      ],
      [APP, 'ls'],
      [HC, 'label', 't7', 'claude.park=never'],
      ...focused('spR', 'tbR7')
    ])
  })

  it('still opens the tab when the terminal can not be labelled', async () => {
    const run = fakeRunner((call) =>
      call.command === HC ? { exitCode: 1, stdout: '{"error":"no"}' } : appAnswers(call)
    )

    const pane = await herdrApp(depsWith(run)).openNewTab({
      workspaceLabel: 'routines',
      tabName: 'nightly ci',
      cwd: '/routines',
      command: 'claude'
    })

    expect(pane).toEqual({ workspaceId: 'spR', tabId: 'tbR7', paneId: 'pR7' })
  })

  it('takes the pane from the reply when it names one, and creates a missing space', async () => {
    const run = fakeRunner((call) =>
      call.args[1] === 'space.new'
        ? { stdout: JSON.stringify({ space: 'spN', tab: 'tbN', pane: 'pN', terminal: 't4' }) }
        : appAnswers(call)
    )

    const pane = await herdrApp(depsWith(run)).openNewTab({
      workspaceLabel: 'chores',
      tabName: 'Note · execute',
      cwd: '/routines',
      command: 'claude'
    })

    expect(pane).toEqual({ workspaceId: 'spN', tabId: 'tbN', paneId: 'pN' })
    expect(lines(run.calls).filter((call) => call[1] === 'ls')).toHaveLength(1)
  })

  it('fails instead of opening a plain terminal when Herdr is not running', async () => {
    const run = fakeRunner(() => ({ exitCode: 1, stdout: '{"error":"no window"}' }))
    const herdr = herdrApp(depsWith(run))

    await expect(
      herdr.openNewTab({ workspaceLabel: 'routines', tabName: 'x', cwd: '/r', command: 'claude' })
    ).rejects.toThrow(HerdrError)
    expect(run.calls.filter((c) => c.command === 'open')).toEqual([])
    expect(await herdr.isRunning()).toBe(false)
    expect(lines(run.calls).at(-1)).toEqual([APP, 'status'])
  })
})

describe('openClaudePane', () => {
  it('opens Claude in a new tab with the draft as its first message, focused at once', async () => {
    const run = fakeRunner(appAnswers)

    const opened = await herdrApp(depsWith(run)).openClaudePane({
      workspaceId: 'spR',
      tabId: null,
      tabName: 'Review PR',
      cwd: '/repo',
      draft: 'About\nit\n'
    })

    expect(opened).toEqual({
      workspaceId: 'spR',
      tabId: 'tbR7',
      paneId: 'pR7',
      sessionId: 'session-9'
    })
    expect(lines(run.calls)).toEqual([
      [
        APP,
        'do',
        'tab.new',
        {
          space: 'spR',
          name: 'Review PR',
          folder: '/repo',
          argv: ['/bin/zsh', '-lc', "cd '/repo' && exec claude 'About\nit'"],
          focus: false
        }
      ],
      [APP, 'ls'],
      // Shown before Claude reports its session.
      ...focused('spR', 'tbR7'),
      [HC, 'get', 't7', '--json']
    ])
  })

  it("splits beside the focused pane when it is in the tab, else the tab's last pane", async () => {
    const inTab = fakeRunner((call) =>
      call.args[0] === 'status' ? { stdout: status('pR1') } : appAnswers(call)
    )
    const elsewhere = fakeRunner((call) =>
      call.args[0] === 'status' ? { stdout: status('pA1') } : appAnswers(call)
    )
    const options = {
      workspaceId: 'spR',
      tabId: 'tbR1',
      tabName: 'x',
      cwd: '/my repo',
      resume: 'session-1'
    }

    const opened = await herdrApp(depsWith(inTab)).openClaudePane(options)
    await herdrApp(depsWith(elsewhere)).openClaudePane(options)

    expect(opened).toEqual({
      workspaceId: 'spR',
      tabId: 'tbR1',
      paneId: 'pR5',
      sessionId: 'session-9'
    })
    const split = (calls: RecordedCall[]): (string | object)[] | undefined =>
      lines(calls).find((call) => call[2] === 'pane.split')
    expect(split(inTab.calls)?.[3]).toEqual({
      direction: 'right',
      pane: 'pR1',
      argv: ['/bin/zsh', '-lc', "cd '/my repo' && exec claude --resume session-1"]
    })
    expect(split(elsewhere.calls)?.[3]).toMatchObject({ pane: 'pR2' })
    expect(lines(inTab.calls).at(-1)).toEqual([HC, 'get', 't5', '--json'])
  })

  it('opens a new space named after the workspace, cuts the tab name and names the pane', async () => {
    const run = fakeRunner(appAnswers)
    const long = 'A card title that is much too long for the tab bar of Herdr'

    const opened = await herdrApp(depsWith(run)).openClaudePane({
      workspaceId: null,
      workspaceLabel: 'chores',
      tabId: null,
      tabName: long,
      paneName: 'review',
      cwd: '/repo',
      resume: 'session-9'
    })

    expect(opened).toEqual({
      workspaceId: 'spR',
      tabId: 'tbR9',
      paneId: 'pR9',
      sessionId: 'session-9'
    })
    const calls = lines(run.calls)
    expect(calls[0]).toEqual([
      APP,
      'do',
      'space.new',
      {
        name: 'chores',
        folder: '/repo',
        tab: 'A card title that is much too long for …',
        argv: ['/bin/zsh', '-lc', "cd '/repo' && exec claude --resume session-9"],
        focus: false
      }
    ])
    expect(calls[2]).toEqual([APP, 'do', 'pane.rename', { pane: 'pR9', name: 'review' }])
  })

  it('waits for Claude to report its session, ignoring a label left by an earlier Claude', async () => {
    let polls = 0
    const run = fakeRunner((call) => {
      if (call.command !== HC) return appAnswers(call)
      polls++
      if (polls === 1) return { exitCode: 1, stdout: '{"error":"not yet"}' }
      if (polls === 2) return { stdout: claudeRunning(null) }
      // A label from a Claude that already exited: the pane runs a shell now.
      if (polls === 3) return { stdout: claudeRunning('old-session', 'shell') }
      return { stdout: claudeRunning('new-session') }
    })
    const slept: number[] = []

    const opened = await herdrApp(
      depsWith(run, { sleep: async (ms) => void slept.push(ms) })
    ).openClaudePane({ workspaceId: 'spR', tabId: null, tabName: 'x', cwd: '/repo' })

    expect(opened.sessionId).toBe('new-session')
    expect(polls).toBe(4)
    expect(slept).toEqual([250, 250, 250])
  })

  it('gives up on the session id after the wait, but keeps the pane', async () => {
    let clock = 0
    const run = fakeRunner((call) =>
      call.command === HC ? { stdout: claudeRunning(null) } : appAnswers(call)
    )

    const opened = await herdrApp(
      depsWith(run, {
        now: () => clock,
        sleep: async (ms) => void (clock += ms),
        sessionWaitMs: 1_000,
        sessionPollMs: 100
      })
    ).openClaudePane({ workspaceId: 'spR', tabId: null, tabName: 'x', cwd: '/repo' })

    expect(opened).toEqual({ workspaceId: 'spR', tabId: 'tbR7', paneId: 'pR7', sessionId: null })
    expect(run.calls.filter((c) => c.command === HC)).toHaveLength(11)
  })

  it('passes a hostile draft and folder safely', async () => {
    const run = fakeRunner(appAnswers)
    const hostile = `-'; rm -rf ~ #"$(whoami)\``

    await herdrApp(depsWith(run)).openClaudePane({
      workspaceId: 'spR',
      tabId: null,
      tabName: hostile,
      cwd: hostile,
      draft: hostile
    })

    const args = JSON.parse(run.calls[0].args[2])
    expect(args.name).toBe(hostile)
    expect(args.folder).toBe(hostile)
    // A leading space keeps the draft from reading as one of claude's flags.
    expect(args.argv[2]).toBe(
      `cd '-'\\''; rm -rf ~ #"$(whoami)\`' && exec claude ' -'\\''; rm -rf ~ #"$(whoami)\`'`
    )
  })

  it('refuses a session id that is not safe on a command line', async () => {
    const run = fakeRunner(appAnswers)
    await expect(
      herdrApp(depsWith(run)).openClaudePane({
        workspaceId: 'spR',
        tabId: null,
        tabName: 'x',
        cwd: '/repo',
        resume: '-rf; x'
      })
    ).rejects.toThrow('Invalid Claude session id')
    expect(run.calls).toEqual([])
  })

  it('fails when the tab is gone', async () => {
    const run = fakeRunner(appAnswers)
    await expect(
      herdrApp(depsWith(run)).openClaudePane({
        workspaceId: 'spR',
        tabId: 'tbGone',
        tabName: 'x',
        cwd: '/repo'
      })
    ).rejects.toThrow(HerdrError)
  })
})

describe('paneExists', () => {
  it('looks for the pane id in the layout, and counts any failure as gone', async () => {
    const herdr = herdrApp(depsWith(fakeRunner(appAnswers)))
    const down = herdrApp(depsWith(fakeRunner(() => ({ exitCode: 1, stdout: '{"error":"x"}' }))))
    const garbled = herdrApp(depsWith(fakeRunner(() => ({ stdout: 'not json' }))))

    expect(await herdr.paneExists('pR2')).toBe(true)
    // A terminal id is not a pane id.
    expect(await herdr.paneExists('t3')).toBe(false)
    expect(await down.paneExists('pR2')).toBe(false)
    expect(await garbled.paneExists('pR2')).toBe(false)
  })
})

describe('focusTab', () => {
  it('shows the space and the tab, then brings Herdr to the front', async () => {
    const run = fakeRunner(appAnswers)

    await herdrApp(depsWith(run)).focusTab({ workspaceId: 'spR', tabId: 'tbR1' })

    expect(lines(run.calls)).toEqual(focused('spR', 'tbR1'))
  })

  it('stops at an error', async () => {
    const run = fakeRunner((call) =>
      call.args[1] === 'tab.select' ? { exitCode: 1, stdout: '{"error":"no tab tbX"}' } : undefined
    )

    await expect(
      herdrApp(depsWith(run)).focusTab({ workspaceId: 'spR', tabId: 'tbX' })
    ).rejects.toThrow('herdr-app failed: no tab tbX')
    expect(run.calls.some((c) => c.command === 'open')).toBe(false)
  })
})

describe('isRunning', () => {
  it('is true when the app answers', async () => {
    expect(await herdrApp(depsWith(fakeRunner())).isRunning()).toBe(true)
  })
})

describe('a new terminal not in the layout yet', () => {
  it('looks again until the layout shows its pane', async () => {
    let lists = 0
    const run = fakeRunner((call) => {
      if (call.command === APP && call.args[0] === 'ls') {
        lists++
        // The first two answers come before the app has placed the new terminal.
        if (lists > 1 && lists <= 3) return { stdout: JSON.stringify({ spaces: [], recent: [] }) }
      }
      return appAnswers(call)
    })

    const opened = await herdrApp(depsWith(run)).openNewTab({
      workspaceLabel: 'routines',
      tabName: 'Daily note',
      cwd: '/routines',
      command: 'echo hi'
    })

    expect(opened.paneId).toBe('pR7')
    expect(lists).toBe(4)
  })
})
