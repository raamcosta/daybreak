import { afterEach, describe, expect, it } from 'vitest'
import { linkKey, type BoardEventInput, type Span } from '@shared/board'
import type { HerdrBackend } from '@shared/settings'
import {
  CHROME,
  GHOSTTY,
  HERDR_APP,
  MINUTE,
  ONE_PASSWORD,
  REPO,
  SLACK_APP,
  STUDIO,
  TEAMS,
  agentStatus,
  appFocus,
  calendarAgenda,
  calendarEvent,
  chromeTab,
  gitBranch,
  githubPr,
  harness,
  herdrFocus,
  herdrPaneClosed,
  herdrPanes,
  ideProjects,
  claudeSession,
  sessionRepo,
  DAYBREAK,
  gitBranchOf,
  jiraIssue,
  journalGoals,
  pane,
  slackMessage,
  time,
  windowTitle,
  type Harness
} from './testHarness'

let h: Harness | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
})

const DAYBREAK_APP = { bundleId: 'com.rafaelcosta.daybreak', name: 'Daybreak' }

const syncPane = pane({ tabLabel: '1', branch: 'fix/ABC-101-sync-timeout' })
/** Another worktree of the same repo, so it has its own branch. */
const POPUP_REPO = `${REPO}-popup`
const popup = pane({
  tabId: 't2',
  tabLabel: 'popup',
  paneId: 'p2',
  cwd: POPUP_REPO,
  repoPath: POPUP_REPO,
  branch: 'fix/hide-popup-window'
})

/** Me in Ghostty on the sync branch from 9:00. */
async function onSearch(): Promise<Harness> {
  const board = await harness({ start: time(9, 0) })
  h = board
  await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(syncPane))
  return board
}

describe('the timeline', () => {
  it('starts a span for what I am on, labelled with the app, repo and branch', async () => {
    const board = await onSearch()

    const snapshot = board.snapshot()
    expect(snapshot.now).toMatchObject({
      kind: 'me',
      label: 'Ghostty · acme-app @ fix/ABC-101-sync-timeout',
      since: time(9, 0)
    })
    expect(snapshot.now?.context?.herdr).toEqual({
      workspace: 'app',
      tab: '1',
      pane: 'p1'
    })
  })

  it('folds a quick look at Slack into the span around it', async () => {
    const board = await onSearch()

    await board.at(time(9, 10), appFocus(SLACK_APP))
    await board.at(time(9, 10, 20), appFocus(GHOSTTY))
    await board.at(time(9, 20))

    const mine = board.snapshot().spans.filter((span) => span.kind === 'me')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ start: time(9, 0), end: null })
  })

  it('splits the span when a switch lasts longer than the fold time', async () => {
    const board = await onSearch()

    await board.at(time(9, 10), appFocus(SLACK_APP))
    await board.at(time(9, 15), appFocus(GHOSTTY))
    await board.at(time(9, 20))

    const mine = board.snapshot().spans.filter((span) => span.kind === 'me')
    expect(mine.map((span) => [span.label, span.start, span.end])).toEqual([
      ['Ghostty · acme-app @ fix/ABC-101-sync-timeout', time(9, 0), time(9, 10)],
      ['Slack', time(9, 10), time(9, 15)],
      ['Ghostty · acme-app @ fix/ABC-101-sync-timeout', time(9, 15), null]
    ])
  })

  it('reads the fold time from the settings as they are now', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ foldSeconds: 120 })

    await board.at(time(9, 10), appFocus(SLACK_APP))
    await board.at(time(9, 11), appFocus(GHOSTTY))

    expect(board.snapshot().spans.filter((span) => span.kind === 'me')).toHaveLength(1)
  })

  it('counts switching herdr tabs as switching what I am on, but only while the terminal is in front', async () => {
    const board = await onSearch()

    await board.at(time(9, 10), herdrFocus(popup))
    await board.at(time(9, 20), appFocus(CHROME))
    await board.at(time(9, 30), herdrFocus(syncPane))
    await board.at(time(9, 40))

    const labels = board
      .snapshot()
      .spans.filter((span) => span.kind === 'me')
      .map((span) => span.label)
    expect(labels).toEqual([
      'Ghostty · acme-app @ fix/ABC-101-sync-timeout',
      'Ghostty · acme-app-popup @ fix/hide-popup-window',
      'Google Chrome'
    ])
  })

  describe('which app is the terminal', () => {
    const labels = (board: Harness): string[] =>
      board
        .snapshot()
        .spans.filter((span) => span.kind === 'me')
        .map((span) => span.label)

    async function inBoth(backend: () => HerdrBackend): Promise<Harness> {
      const board = await harness({ start: time(9, 0), herdrBackend: backend })
      h = board
      await board.at(time(9, 0), herdrFocus(syncPane), appFocus(GHOSTTY))
      await board.at(time(9, 10), appFocus(HERDR_APP))
      await board.at(time(9, 20))
      return board
    }

    it('is Ghostty, not the Herdr app, when herdr runs in the terminal', async () => {
      const board = await inBoth(() => 'tui')

      expect(labels(board)).toEqual(['Ghostty · acme-app @ fix/ABC-101-sync-timeout', 'Herdr'])
    })

    it('is the Herdr app, not Ghostty, when herdr runs as the app', async () => {
      const board = await inBoth(() => 'app')

      expect(labels(board)).toEqual(['Ghostty', 'Herdr · acme-app @ fix/ABC-101-sync-timeout'])
    })

    it('follows a change of backend while running', async () => {
      let backend: HerdrBackend = 'tui'
      const board = await harness({ start: time(9, 0), herdrBackend: () => backend })
      h = board

      await board.at(time(9, 0), herdrFocus(syncPane), appFocus(GHOSTTY))
      backend = 'app'
      await board.at(time(9, 10), appFocus(HERDR_APP))
      await board.at(time(9, 20), appFocus(GHOSTTY))
      await board.at(time(9, 30))

      expect(labels(board)).toEqual([
        'Ghostty · acme-app @ fix/ABC-101-sync-timeout',
        'Herdr · acme-app @ fix/ABC-101-sync-timeout',
        'Ghostty'
      ])
    })
  })

  describe('T3 Code next to herdr', () => {
    const T3 = { bundleId: 'com.t3tools.t3code', name: 'T3 Code' }
    const labels = (board: Harness): string[] =>
      board
        .snapshot()
        .spans.filter((span) => span.kind === 'me')
        .map((span) => span.label)
    const SDK = '/Users/me/code/sdk'
    const thread = pane({
      workspaceId: 't3:proj',
      tabId: 't3:mcp:a',
      paneId: 't3:mcp:a',
      tabLabel: 'Logs',
      cwd: SDK,
      repoPath: SDK,
      branch: 'fix/ABC-200-logs',
      agent: 'claude',
      agentStatus: 'working',
      agentSessionId: 's1'
    })
    const t3Panes = (panes: (typeof thread)[]): BoardEventInput => ({
      source: 'herdr',
      kind: 'panes',
      payload: { panes, host: 't3' },
      keys: []
    })

    it("takes T3's open thread while T3 Code is in front, and herdr's pane while herdr is", async () => {
      const board = await harness({ start: time(9, 0), herdrBackend: () => 'app' })
      h = board
      await board.at(time(9, 0), herdrFocus(syncPane), appFocus(HERDR_APP))
      await board.at(time(9, 10), herdrFocus(thread), appFocus(T3))
      await board.at(time(9, 20), appFocus(HERDR_APP))
      await board.at(time(9, 30))

      expect(labels(board)).toEqual([
        'Herdr · acme-app @ fix/ABC-101-sync-timeout',
        'T3 Code · sdk @ fix/ABC-200-logs',
        'Herdr · acme-app @ fix/ABC-101-sync-timeout'
      ])
    })

    it("keeps each app's panes, and opens a session open in both where it last ran", async () => {
      const opened: string[] = []
      const board = await harness({
        start: time(9, 0),
        herdrBackend: () => 'app',
        openHerdrTab: async (tab) => {
          opened.push(tab.tabId)
        }
      })
      h = board
      const parked = pane({ agent: 'claude', agentStatus: 'idle', agentSessionId: 's1' })
      const key = linkKey.claudeSession('s1')
      await board.at(time(9, 0), t3Panes([thread]), claudeSession({ entrypoint: 't3-code' }))
      // herdr's own list leaves T3's thread open.
      await board.at(time(9, 1), herdrPanes([parked]))
      await board.board.actions.openInHerdr({ key })
      expect(opened).toEqual(['t3:mcp:a'])

      await board.at(
        time(9, 2),
        claudeSession({ entrypoint: 'cli', updatedAt: time(9, 2), prompts: ['back in herdr'] })
      )
      await board.board.actions.openInHerdr({ key })
      expect(opened).toEqual(['t3:mcp:a', 't1'])
    })
  })

  it('starts a new span when the branch of the focused pane changes', async () => {
    const board = await onSearch()

    await board.at(time(9, 10), gitBranch('fix/ABC-5000-retry', 'fix/ABC-101-sync-timeout'))
    await board.at(time(9, 20))

    expect(board.snapshot().now?.label).toBe('Ghostty · acme-app @ fix/ABC-5000-retry')
  })

  it('gives a chat app no repo, even when a branch changes while it is in front', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ windowTitles: true })

    await board.at(time(9, 5), appFocus(SLACK_APP), windowTitle(SLACK_APP, 'acme-app (Channel)'))
    await board.at(time(9, 6), gitBranch('feature/background-agent', 'fix/ABC-101-sync-timeout'))
    await board.at(time(9, 10))

    expect(board.snapshot().now?.label).toBe('Slack · acme-app (Channel)')
    expect(board.snapshot().now?.context?.repo).toBeNull()
    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('Background agent')
  })

  it('makes away, paused and private spans; private ones keep only the time', async () => {
    const board = await onSearch()

    await board.at(time(10, 0), appFocus(ONE_PASSWORD), windowTitle(ONE_PASSWORD, null, true))
    await board.at(time(10, 5), appFocus(GHOSTTY))
    await board.at(time(10, 10))
    board.power.emit('lock-screen')
    await board.at(time(10, 10, 1))
    await board.at(time(11, 0))
    board.power.emit('unlock-screen')
    await board.at(time(11, 0, 1))
    await board.at(time(11, 30))
    board.board.actions.setSettings({ paused: true })
    await board.at(time(11, 30, 1))
    await board.at(time(12, 0))

    const spans = board.snapshot().spans.filter((span) => span.kind !== 'agent')
    expect(spans.map((span) => [span.kind, span.label])).toEqual([
      ['me', 'Ghostty · acme-app @ fix/ABC-101-sync-timeout'],
      ['private', 'Private'],
      ['me', 'Ghostty · acme-app @ fix/ABC-101-sync-timeout'],
      ['away', 'Away'],
      ['me', 'Ghostty · acme-app @ fix/ABC-101-sync-timeout'],
      ['paused', 'Paused']
    ])
    const privateSpan = spans.find((span) => span.kind === 'private')
    expect(privateSpan?.context).toMatchObject({ app: null, windowTitle: null, private: true })
    expect(board.snapshot().timeByApp.find((app) => app.app === 'Private')?.ms).toBe(5 * MINUTE)
    expect(board.snapshot().now).toMatchObject({ kind: 'paused', since: time(11, 30) })
  })

  it('lets system apps like Universal Control and the login window pass without a span', async () => {
    const board = await onSearch()
    const universal = { bundleId: 'com.apple.universalcontrol', name: 'Universal Control' }
    const login = { bundleId: 'com.apple.loginwindow', name: 'loginwindow' }
    await board.at(time(9, 10), appFocus(universal), windowTitle(universal, 'Universal Control'))
    await board.at(time(9, 20), appFocus(login))
    await board.at(time(9, 40))

    const mine = board.snapshot().spans.filter((span) => span.kind !== 'agent')
    expect(mine.map((span) => span.label)).toEqual([
      'Ghostty · acme-app @ fix/ABC-101-sync-timeout'
    ])
    expect(board.snapshot().now?.since).toBe(time(9, 0))
  })

  it('treats an app that I add to the ignore list as private at once', async () => {
    const board = await onSearch()
    await board.at(time(9, 10), appFocus(SLACK_APP))
    await board.at(time(9, 15))

    board.board.actions.setSettings({ ignoreApps: [SLACK_APP.bundleId] })
    await board.at(time(9, 16))

    expect(board.snapshot().now).toMatchObject({ kind: 'private', label: 'Private' })
  })

  it('starts with a paused span when tracking was paused before a restart', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ paused: true })
    await board.at(time(9, 30))

    await board.restart(time(9, 30, 10))

    expect(board.snapshot().now).toMatchObject({ kind: 'paused' })
  })

  it('ends spans left open by a crash at the last heartbeat', async () => {
    const board = await onSearch()
    await board.at(time(17, 0))

    await board.restart(time(17, 0, 10))
    const quick = board.snapshot()
    expect(quick.now).toMatchObject({ since: time(9, 0) })

    await board.restart(time(21, 0))
    const later = board.snapshot()
    expect(later.now).toBeNull()
    expect(later.spans.at(-1)?.end).toBeGreaterThanOrEqual(time(17, 0))
    expect(later.spans.at(-1)?.end).toBeLessThanOrEqual(time(17, 0, 30))
  })
})

describe('focus', () => {
  it('makes a card for a new branch and focuses it after the focus time', async () => {
    const board = await onSearch()

    await board.at(time(9, 1))
    expect(board.snapshot().cards).toEqual([])

    await board.at(time(9, 2))
    const card = board.card('ABC-101 Sync timeout')
    expect(card).toMatchObject({ column: 'in_progress', lane: 'focused' })
    expect(card.links).toEqual(
      expect.arrayContaining([
        linkKey.branch(REPO, 'fix/ABC-101-sync-timeout'),
        linkKey.ticket('ABC-101')
      ])
    )
    expect(board.trail('ABC-101 Sync timeout')).toEqual([
      "Created: you've been in Ghostty on fix/ABC-101-sync-timeout",
      "Moved to Focused: you've been in Ghostty on fix/ABC-101-sync-timeout for 2 min"
    ])
    expect(board.snapshot().now?.cardId).toBe(card.id)
  })

  it('pauses the focused card when I focus another, and keeps only one focused', async () => {
    const board = await onSearch()
    await board.at(time(9, 30), herdrFocus(popup))
    await board.at(time(9, 40))

    expect(board.card('ABC-101 Sync timeout')).toMatchObject({ lane: 'waiting_me' })
    expect(board.trail('ABC-101 Sync timeout').at(-1)).toBe('Paused 09:31: you switched to "popup"')
    expect(board.card('popup').lane).toBe('focused')
    expect(board.snapshot().cards.filter((card) => card.lane === 'focused')).toHaveLength(1)
  })

  it('leaves Focused empty once I have been on something with no card for the focus time', async () => {
    const board = await onSearch()
    await board.at(time(9, 30), appFocus(SLACK_APP))
    await board.at(time(9, 31))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')

    await board.at(time(9, 32))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
    expect(board.trail('ABC-101 Sync timeout').at(-1)).toBe("Paused 09:31: you've been in Slack")
    expect(board.snapshot().cards.filter((card) => card.lane === 'focused')).toEqual([])

    await board.at(time(9, 40), appFocus(GHOSTTY))
    await board.at(time(9, 42))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')
  })

  it('keeps the focused card while I am away', async () => {
    const board = await onSearch()
    await board.at(time(9, 30))
    board.power.emit('lock-screen')
    await board.at(time(10, 30))

    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')
  })

  it('empties Focused when I come back after a long time away, but not after a short break', async () => {
    const board = await onSearch()
    board.power.emit('lock-screen')
    await board.at(time(9, 40))
    board.power.emit('unlock-screen')
    await board.at(time(9, 41))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')

    board.power.emit('lock-screen')
    await board.at(time(11, 0))
    board.power.emit('unlock-screen')
    await board.at(time(11, 0, 5))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
    expect(board.trail('ABC-101 Sync timeout').at(-1)).toContain('you were away')
  })

  it('changes nothing while I have not touched the Mac, before it counts me as away', async () => {
    const board = await onSearch()
    await board.at(time(9, 30), appFocus(SLACK_APP))
    // The Mac says I'm away only after 5 min with no input, and then dates it back.
    board.power.idleSeconds = 90
    await board.at(time(9, 34))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')

    board.power.idleSeconds = 0
    await board.at(time(9, 34, 20))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
  })

  it("leaves Focused alone while I look at the Board's own windows", async () => {
    const board = await onSearch()
    await board.at(time(9, 30), appFocus(DAYBREAK_APP), windowTitle(DAYBREAK_APP, 'Board events'))
    await board.at(time(9, 40))

    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')
    expect(board.snapshot().now?.label).toBe('Daybreak')
  })

  it('focuses a new PR page even when its ticket is on a card that is done', async () => {
    const board = await onSearch()
    await board.at(time(9, 30))
    board.board.actions.markDone(board.card('ABC-101 Sync timeout').id)
    await board.at(time(9, 31), herdrFocus(popup))
    await board.at(time(9, 34))
    expect(board.card('popup').lane).toBe('focused')

    await board.at(
      time(9, 35),
      appFocus(CHROME),
      chromeTab(
        'https://github.com/example/acme-app/pull/341',
        '[ABC-101] Report sync stats by ivan · Pull Request #341 · example/acme-app'
      )
    )
    await board.at(time(9, 38))

    const focused = board.snapshot().cards.filter((card) => card.lane === 'focused')
    expect(focused).toHaveLength(1)
    expect(focused[0]?.links).toContain('pr:https://github.com/example/acme-app/pull/341')
    expect(board.card('ABC-101 Sync timeout').column).toBe('done')
  })

  it('empties Focused while I am on work that is done', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), herdrFocus(popup))
    await board.at(time(9, 8))
    board.board.actions.markDone(board.card('ABC-101 Sync timeout').id)
    expect(board.card('popup').lane).toBe('focused')

    await board.at(time(9, 10), herdrFocus(syncPane))
    await board.at(time(9, 13))

    expect(board.card('popup').lane).toBe('waiting_me')
    expect(board.trail('popup').at(-1)).toContain('which is done')
  })

  it('does not make a card again for a PR page I dismissed, and leaves Focused empty there', async () => {
    const board = await onSearch()
    const page = chromeTab(
      'https://github.com/example/sdk/pull/234/files',
      'Export SDK by alice · Pull Request #234 · example/sdk'
    )
    await board.at(time(9, 30), appFocus(CHROME), page)
    await board.at(time(9, 33))
    board.board.actions.dismissAsk(board.card('Export SDK').id)

    await board.at(time(9, 40), appFocus(GHOSTTY))
    await board.at(time(9, 50), appFocus(CHROME), page)
    await board.at(time(9, 53))

    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('Export SDK')
    expect(board.snapshot().cards.filter((card) => card.lane === 'focused')).toEqual([])
  })

  it('puts time on a page whose title names a PR number on the one card with that PR', async () => {
    const board = await onSearch()
    await board.at(
      time(9, 30),
      appFocus(CHROME),
      chromeTab(
        'https://github.com/example/sdk/pull/234',
        'Export SDK by alice · Pull Request #234 · example/sdk'
      )
    )
    await board.at(time(9, 33), appFocus(GHOSTTY))
    await board.at(
      time(9, 40),
      appFocus(CHROME),
      chromeTab('file:///Users/me/notes/flows.html', 'PR #234: export flows')
    )
    await board.at(time(9, 45))

    const span = board.snapshot().spans.find((one) => one.label.includes('export flows'))
    expect(span?.cardId).toBe(board.card('Export SDK').id)
    expect(board.card('Export SDK').lane).toBe('focused')
  })

  it('leaves a PR number unlinked when two cards have a PR of that number', async () => {
    const board = await onSearch()
    for (const [at, repo] of [
      [time(9, 30), 'sdk'],
      [time(9, 34), 'app']
    ] as const) {
      await board.at(
        at,
        appFocus(CHROME),
        chromeTab(
          `https://github.com/example/${repo}/pull/234`,
          `Export ${repo} by alice · Pull Request #234 · example/${repo}`
        )
      )
    }
    await board.at(time(9, 38), appFocus(GHOSTTY))
    await board.at(
      time(9, 40),
      appFocus(CHROME),
      chromeTab('file:///Users/me/notes/flows.html', 'PR #234: export flows')
    )
    await board.at(time(9, 45))

    const span = board.snapshot().spans.find((one) => one.label.includes('export flows'))
    expect(span?.cardId).toBeNull()
    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('PR #234: export flows')
  })

  it('does not make a card for a default branch or an app with no keys', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(pane({ branch: 'main' })))
    await board.at(time(9, 10), appFocus(SLACK_APP))
    await board.at(time(9, 20))

    expect(board.snapshot().cards).toEqual([])
  })

  it('links time in an IDE to the card of the repo named in its window title', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(time(9, 5))

    await board.at(
      time(9, 10),
      appFocus(STUDIO),
      windowTitle(STUDIO, 'acme-app – SearchTimeout.kt')
    )
    await board.at(time(9, 20))

    const card = board.card('ABC-101 Sync timeout')
    expect(board.snapshot().now).toMatchObject({
      label: 'Android Studio · acme-app @ fix/ABC-101-sync-timeout',
      cardId: card.id
    })
    const time_ = board.snapshot().timeByCard.find((entry) => entry.cardId === card.id)
    expect(time_?.ms).toBe(20 * MINUTE)
  })

  it('links time in an IDE to the open project when the title names only the project', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(time(9, 5))
    const popupProject = {
      path: POPUP_REPO,
      repoPath: POPUP_REPO,
      branch: 'fix/hide-popup-window'
    }

    await board.at(
      time(9, 10),
      ideProjects([popupProject]),
      appFocus(STUDIO),
      windowTitle(STUDIO, 'AcmeApp – Popup.kt [AcmeApp.app.main]')
    )
    await board.at(time(9, 20))

    expect(board.snapshot().now?.label).toBe(
      'Android Studio · acme-app-popup @ fix/hide-popup-window'
    )
    const card = board.snapshot().cards.find((one) => one.id === board.snapshot().now?.cardId)
    expect(card?.links).toContain(linkKey.branch(POPUP_REPO, 'fix/hide-popup-window'))
    expect(card?.lane).toBe('focused')
  })

  it('picks the open project the IDE title shows, else the one brought to the front last', async () => {
    const board = await onSearch()
    board.board.actions.setSettings({ windowTitles: true })
    const syncPane = { path: REPO, repoPath: REPO, branch: 'fix/ABC-101-sync-timeout' }
    const popupProject = {
      path: POPUP_REPO,
      repoPath: POPUP_REPO,
      branch: 'fix/hide-popup-window'
    }
    await board.at(
      time(9, 5),
      ideProjects([
        { ...syncPane, activatedAt: time(9, 4) },
        { ...popupProject, activatedAt: time(9, 1) }
      ]),
      appFocus(STUDIO),
      windowTitle(STUDIO, 'AcmeApp – Sync.kt')
    )
    expect(board.snapshot().now?.label).toContain('@ fix/ABC-101-sync-timeout')

    await board.at(time(9, 10), windowTitle(STUDIO, `AcmeApp [${POPUP_REPO}] – Popup.kt`))
    await board.at(time(9, 11))
    expect(board.snapshot().now?.label).toContain('@ fix/hide-popup-window')
  })

  it('waits quietly when I lock the screen while a switch is still folding', async () => {
    const board = await onSearch()
    await board.at(time(9, 1, 20))
    board.power.emit('lock-screen')
    await board.at(time(9, 1, 21))

    const before = board.clock.fired
    await board.at(time(9, 1, 45))

    expect(board.clock.fired - before).toBeLessThan(30)
    expect(board.snapshot().cards).toEqual([])
    await board.at(time(9, 5))
    expect(board.snapshot().now).toMatchObject({ kind: 'away', since: time(9, 1, 20) })
  })

  it('makes a card I move to Focused the focused one, until I work on another for the focus time', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const doc = board.board.actions.addCard({ title: 'Write the doc', column: 'today', lane: null })

    await board.at(time(9, 10))
    board.board.actions.moveCard({ cardId: doc.id, column: 'in_progress', lane: 'focused' })
    const focused = (): string[] =>
      board
        .snapshot()
        .cards.filter((card) => card.lane === 'focused')
        .map((card) => card.title)
    expect(focused()).toEqual(['Write the doc'])
    expect(board.card('Write the doc').locks.place).toBe(false)
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
    expect(board.trail('ABC-101 Sync timeout').at(-1)).toBe(
      'Paused 09:10: you moved "Write the doc" to Focused'
    )

    await board.at(time(9, 11, 29))
    expect(focused()).toEqual(['Write the doc'])
    await board.at(time(9, 12))
    expect(focused()).toEqual(['ABC-101 Sync timeout'])
    expect(board.card('Write the doc')).toMatchObject({
      lane: 'waiting_me',
      locks: { place: false }
    })
  })

  it('treats a card I drop into Focused like one I move there', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const doc = board.board.actions.addCard({ title: 'Write the doc', column: 'today', lane: null })
    board.board.actions.placeCard({
      cardId: doc.id,
      column: 'in_progress',
      lane: 'focused',
      beforeId: null
    })

    expect(board.card('Write the doc').lane).toBe('focused')
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
  })

  it('leaves a card I placed myself where I put it until I work on it again', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const card = board.card('ABC-101 Sync timeout')
    board.board.actions.moveCard({ cardId: card.id, column: 'today', lane: null })

    await board.at(time(9, 10), herdrFocus(popup))
    await board.at(time(9, 15))
    expect(board.card('ABC-101 Sync timeout')).toMatchObject({ column: 'today', lane: null })

    // Being on it again is news my move didn't weigh.
    await board.at(time(9, 20), herdrFocus(syncPane))
    await board.at(time(9, 30))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')
  })
})

describe('Ongoing and Parked', () => {
  const PR = 'https://github.com/example/acme-app/pull/330'

  it('brings an ongoing card home after I focus on it, and a merged PR does not close it', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const card = board.board.actions.addCard({
      title: 'Improve the Board',
      column: 'in_progress',
      lane: 'ongoing'
    })
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.herdrPane('p2') })
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.pr(PR) })
    expect(board.card('Improve the Board')).toMatchObject({
      ongoing: true,
      locks: { place: false }
    })

    await board.at(time(9, 10), herdrFocus(popup))
    await board.at(time(9, 15))
    expect(board.card('Improve the Board').lane).toBe('focused')

    await board.at(time(9, 20), herdrFocus(syncPane))
    await board.at(time(9, 25))
    expect(board.card('Improve the Board').lane).toBe('ongoing')

    await board.at(time(9, 30), githubPr({ state: 'merged' }))
    expect(board.card('Improve the Board')).toMatchObject({
      column: 'in_progress',
      lane: 'ongoing'
    })

    board.board.actions.markDone(card.id)
    expect(board.card('Improve the Board').column).toBe('done')
  })

  it('takes a parked card out of Parked when I work on it', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const card = board.board.actions.addCard({
      title: 'Try the beta',
      column: 'in_progress',
      lane: 'parked'
    })
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.herdrPane('p2') })
    expect(board.card('Try the beta')).toMatchObject({
      ongoing: false,
      locks: { place: false }
    })

    await board.at(time(9, 10), herdrFocus(popup))
    await board.at(time(9, 15))
    expect(board.card('Try the beta').lane).toBe('focused')

    await board.at(time(9, 20), herdrFocus(syncPane))
    await board.at(time(9, 25))
    expect(board.card('Try the beta').lane).toBe('waiting_me')
  })
})

describe('agents', () => {
  it('moves a card to Agents working while its agent works, and to Waiting for me when it stops', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), herdrFocus(popup))
    await board.at(time(9, 10), herdrFocus(syncPane))
    await board.at(time(9, 15))
    expect(board.card('popup').lane).toBe('waiting_me')

    await board.at(time(9, 20), agentStatus(popup, 'working', 'idle'))
    expect(board.card('popup').lane).toBe('agents')
    expect(board.trail('popup').at(-1)).toBe(
      'Moved to Agents working: the agent in herdr tab "popup" started working'
    )

    await board.at(time(9, 50), agentStatus(popup, 'done', 'working'))
    expect(board.card('popup').lane).toBe('waiting_me')
    expect(board.trail('popup').at(-1)).toBe(
      'Agent stopped in herdr tab "popup", so it left Agents working'
    )

    const popupId = board.card('popup').id
    const agentSpan = board.snapshot().spans.find((span) => span.kind === 'agent')
    expect(agentSpan).toMatchObject({
      start: time(9, 20),
      end: time(9, 50),
      cardId: popupId,
      label: 'Claude, on its own'
    })
    const entry = board.snapshot().timeByCard.find((e) => e.cardId === popupId)
    expect(entry?.agentMs).toBe(30 * MINUTE)
  })

  it('counts no agent time while the Mac sleeps, though herdr still says working', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), herdrFocus(popup))
    await board.at(time(9, 10), herdrFocus(syncPane))
    await board.at(time(9, 20), agentStatus(popup, 'working', 'idle'))
    await board.at(time(9, 30))
    board.power.emit('suspend')
    await board.at(time(9, 30, 1))
    await board.at(time(12, 0))
    board.power.emit('resume')
    await board.at(time(12, 0, 1))
    await board.at(time(12, 10), agentStatus(popup, 'done', 'working'))

    const agents = board.snapshot().spans.filter((span) => span.kind === 'agent')
    expect(agents.map((span) => [span.start, span.end])).toEqual([
      [time(9, 20), time(9, 30)],
      [time(12, 0), time(12, 10)]
    ])
    expect(board.card('popup').lane).toBe('waiting_me')
  })

  it('starts the span of an agent that began while the Mac slept only on wake', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), herdrFocus(popup))
    await board.at(time(9, 10), herdrFocus(syncPane))
    await board.at(time(9, 30))
    board.power.emit('suspend')
    await board.at(time(9, 30, 1))
    await board.at(time(10, 0), agentStatus(popup, 'working', 'idle'))
    await board.at(time(10, 5), agentStatus(popup, 'done', 'working'))
    await board.at(time(11, 0), agentStatus(popup, 'working', 'done'))
    await board.at(time(12, 0))
    board.power.emit('resume')
    await board.at(time(12, 0, 1))
    await board.at(time(12, 30), agentStatus(popup, 'done', 'working'))

    const agents = board.snapshot().spans.filter((span) => span.kind === 'agent')
    expect(agents.map((span) => [span.start, span.end])).toEqual([[time(12, 0), time(12, 30)]])
  })

  it('takes a card out of Agents working when I close the pane of an agent that stopped while I watched', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), herdrFocus(popup))
    await board.at(time(9, 10), herdrFocus(syncPane))
    await board.at(time(9, 20), agentStatus(popup, 'working', 'idle'))
    await board.at(time(9, 50), herdrFocus(popup))
    await board.at(time(9, 50, 30), agentStatus(popup, 'done', 'working'))
    expect(board.card('popup').lane).toBe('agents')

    await board.at(time(9, 51), herdrPaneClosed(popup))

    expect(board.card('popup').lane).toBe('waiting_me')
    expect(board.trail('popup').at(-1)).toBe(
      'Moved to Waiting for me: the herdr pane of its agent closed'
    )
  })

  it('makes a card in Agents working for an agent on a new branch', async () => {
    const board = await onSearch()
    const other = pane({
      tabId: 't3',
      paneId: 'p3',
      cwd: `${REPO}-export`,
      repoPath: `${REPO}-export`,
      branch: 'feature/export-sdk'
    })

    await board.at(time(9, 5), agentStatus(other, 'working', 'idle'))

    expect(board.card('Export sdk')).toMatchObject({ lane: 'agents' })
    expect(board.trail('Export sdk')).toEqual(['Created: an agent started on feature/export-sdk'])
  })

  it('puts an agent on the card its tab is named after, even when herdr cut the name short', async () => {
    const board = await onSearch()
    const title = 'Review: [XYZ-142] Dark mode on the settings page'
    board.board.actions.addCard({ title, column: 'today', lane: null })
    const review = pane({
      tabId: 't3',
      tabLabel: 'Review: [XYZ-142] Dark mode on the…',
      paneId: 'p3',
      cwd: `${REPO}-review`,
      repoPath: `${REPO}-review`,
      branch: 'fix/hide-popup-render-window'
    })

    await board.at(time(9, 5), agentStatus(review, 'working', 'idle'))

    const cards = board.snapshot().cards.filter((card) => card.title.includes('XYZ-142'))
    expect(cards.map((card) => card.title)).toEqual([title])
    expect(board.card(title).links).toContain(linkKey.ticket('XYZ-142'))
    expect(board.card(title).lane).toBe('agents')
  })

  it('does not put an agent on a card whose title only starts like a short tab name', async () => {
    const board = await onSearch()
    board.board.actions.addCard({ title: 'Review the plan', column: 'today', lane: null })
    const review = pane({
      tabId: 't3',
      tabLabel: 'Review…',
      paneId: 'p3',
      cwd: `${REPO}-export`,
      repoPath: `${REPO}-export`,
      branch: 'feature/export-sdk'
    })

    await board.at(time(9, 5), agentStatus(review, 'working', 'idle'))

    expect(board.card('Review the plan').links).not.toContain(linkKey.herdrPane('p3'))
    expect(board.card('Review…')).toMatchObject({ lane: 'agents' })
  })

  it('links agents in tabs that share one checkout by their tab, not by the branch', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const shared = { cwd: REPO, repoPath: REPO, branch: 'feature/ABC-7-shared' }
    const syncPane = pane({ ...shared, tabId: 't1', tabLabel: 'sync', paneId: 'p1' })
    const popup = pane({ ...shared, tabId: 't2', tabLabel: 'popup', paneId: 'p2' })
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(syncPane))
    await board.at(time(9, 0, 1), agentStatus(popup, 'working', 'idle'))
    await board.at(time(9, 3))

    expect(board.card('popup')).toMatchObject({
      lane: 'agents',
      links: [linkKey.herdrPane('p2')]
    })
    expect(board.card('sync')).toMatchObject({
      lane: 'focused',
      links: [linkKey.herdrPane('p1')]
    })
  })

  it('names a card after the pane I named, not its tab', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const shared = { cwd: REPO, repoPath: REPO, branch: 'feature/ABC-7-shared' }
    const lib = pane({ ...shared, tabId: 't1', tabLabel: 'search', paneLabel: 'unit tests' })
    const other = pane({ ...shared, tabId: 't2', tabLabel: 'popup', paneId: 'p2' })
    await board.at(time(9, 0), herdrPanes([lib, other]), appFocus(GHOSTTY), herdrFocus(lib))
    await board.at(time(9, 3))

    expect(board.card('unit tests')).toMatchObject({ lane: 'focused' })
  })

  it("names an agent's card after its pane's title, not its tab, before its session is read", async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const flaky = pane({
      tabLabel: 'cleanup script',
      agent: 'claude',
      title: '◐ check flaky tests',
      agentSessionId: 's9'
    })
    await board.at(time(9, 0), herdrPanes([flaky]), agentStatus(flaky, 'working', 'idle'))

    expect(board.card('check flaky tests')).toMatchObject({ lane: 'agents' })
  })

  it('knows a checkout is shared from the start, before the other tabs send anything', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const branch = 'fix/hide-popup-window'
    const shared = { cwd: REPO, repoPath: REPO, branch }
    const chat = pane({ ...shared, tabId: 't1', tabLabel: 'claude chat', paneId: 'p1' })
    const journal = pane({ ...shared, tabId: 't2', tabLabel: 'daily journal', paneId: 'p2' })
    const pr = githubPr({ branch })
    await board.at(time(9, 0), { ...pr, keys: [...(pr.keys ?? []), linkKey.branch(REPO, branch)] })
    await board.at(time(9, 0, 1), herdrPanes([chat, journal]), appFocus(GHOSTTY), herdrFocus(chat))
    await board.at(time(9, 3))

    expect(board.card('claude chat')).toMatchObject({ lane: 'focused' })
    expect(board.card('Hide the popup window').lane).not.toBe('focused')
  })

  it("links a session in the shared checkout to the repo it edits, not the checkout's branch", async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const popup = 'fix/hide-popup-window'
    const shared = { cwd: REPO, repoPath: REPO, branch: popup }
    const chat = pane({
      ...shared,
      tabId: 't1',
      tabLabel: 'claude chat',
      paneId: 'p1',
      agent: 'claude',
      title: '◑ Claude Code',
      agentSessionId: 's1'
    })
    const journal = pane({ ...shared, tabId: 't2', tabLabel: 'daily journal', paneId: 'p2' })
    const pr = githubPr({ branch: popup })
    await board.at(time(9, 0), { ...pr, keys: [...(pr.keys ?? []), linkKey.branch(REPO, popup)] })
    await board.at(
      time(9, 0, 1),
      herdrPanes([chat, journal]),
      claudeSession({
        title: 'Board session titles',
        repos: [sessionRepo(DAYBREAK, 'board-titles', 4), sessionRepo(REPO, popup, 0, 6)]
      }),
      appFocus(GHOSTTY),
      herdrFocus(chat)
    )
    await board.at(time(9, 3))

    expect(board.card('Board session titles')).toMatchObject({
      lane: 'focused',
      links: [linkKey.branch(DAYBREAK, 'board-titles'), linkKey.claudeSession('s1')]
    })
    expect(board.card('Hide the popup window').lane).not.toBe('focused')
    expect(board.snapshot().now?.label).toBe('Ghostty · daybreak @ board-titles')
  })

  it('names a session that edits another repo on its main branch after that repo, not the tab', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const shared = { cwd: REPO, repoPath: REPO, branch: 'fix/hide-popup-window' }
    const chat = pane({ ...shared, tabLabel: 'claude chat', agent: 'claude', agentSessionId: 's1' })
    const other = pane({ ...shared, tabId: 't2', tabLabel: 'daily journal', paneId: 'p2' })
    await board.at(
      time(9, 0),
      herdrPanes([chat, other]),
      claudeSession({ repos: [sessionRepo(DAYBREAK, 'main', 9)] }),
      appFocus(GHOSTTY),
      herdrFocus(chat)
    )
    await board.at(time(9, 3))

    expect(board.card('daybreak')).toMatchObject({
      lane: 'focused',
      links: [linkKey.claudeSession('s1')]
    })
  })

  it("names an agent's card after its session, and joins the card of the branch the session edits", async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const shared = { cwd: REPO, repoPath: REPO, branch: 'fix/hide-popup-window' }
    const chat = pane({ ...shared, tabLabel: 'claude chat', agentSessionId: 's1' })
    const other = pane({ ...shared, tabId: 't2', tabLabel: 'daily journal', paneId: 'p2' })
    const prUrl = 'https://github.com/me/daybreak/pull/7'
    await board.at(time(9, 0), herdrPanes([chat, other]), appFocus(SLACK_APP))
    await board.at(
      time(9, 0, 1),
      gitBranchOf(DAYBREAK, 'board-titles'),
      githubPr({
        url: prUrl,
        repo: 'me/daybreak',
        number: 7,
        title: 'Know what Claude sessions are about',
        branch: 'board-titles'
      })
    )
    // The agent starts before its transcript is read: the tab is all there is.
    await board.at(time(9, 1), agentStatus(chat, 'working', 'idle'))
    expect(board.card('claude chat').lane).toBe('agents')

    await board.at(
      time(9, 1, 2),
      claudeSession({
        title: 'Board session titles',
        repos: [sessionRepo(DAYBREAK, 'board-titles', 3)]
      })
    )
    const cards = board.snapshot().cards.filter((card) => card.column !== 'done')
    expect(cards.map((card) => card.title)).toEqual(['Know what Claude sessions are about'])
    expect(cards[0].links).toEqual(
      expect.arrayContaining([linkKey.pr(prUrl), linkKey.claudeSession('s1')])
    )
  })

  it('links a session that names the PR of one card, though it edits nothing', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const analytics = 'https://github.com/example/app/pull/512'
    const other = 'https://github.com/example/acme-app/pull/229'
    const review = { isMine: false, author: 'dave', reviewAskedOfMe: true }
    await board.at(
      time(9, 0),
      githubPr({ ...review, url: analytics, number: 512, title: 'Events', branch: 'events' }),
      githubPr({ ...review, url: other, number: 229, title: 'Offline', branch: 'offline' })
    )
    await board.at(
      time(9, 1),
      claudeSession({
        sessionId: 's5',
        title: 'search PR 512',
        prompts: [`check PR ${analytics}`]
      }),
      // Two cards are named: which one it is about is not clear.
      claudeSession({ sessionId: 's6', prompts: [`compare ${analytics} and ${other}`] })
    )

    expect(board.card('Review: Events').links).toEqual([
      linkKey.pr(analytics),
      linkKey.claudeSession('s5')
    ])
    expect(board.card('Review: Offline').links).toEqual([linkKey.pr(other)])
  })

  it('links the thread or PR I give an agent to its card, unless another card has it', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const reviewed = 'https://github.com/example/app/pull/512'
    const thread = 'https://example.slack.com/archives/C1/p1797376551371509'
    await board.at(
      time(9, 0),
      githubPr({
        isMine: false,
        author: 'dave',
        reviewAskedOfMe: true,
        url: reviewed,
        number: 512,
        title: 'Events',
        branch: 'events'
      })
    )
    const agent = pane({ tabLabel: 'help request', agentSessionId: 's8' })
    await board.at(time(9, 1), appFocus(SLACK_APP), agentStatus(agent, 'working', 'idle'))

    await board.at(
      time(9, 2),
      claudeSession({
        sessionId: 's8',
        prompts: [`look at ${thread}, it is like ${reviewed}`],
        links: [linkKey.slack(thread), linkKey.pr(reviewed)]
      })
    )

    // The PR may only be an example, so the two cards stay apart.
    expect(board.card('help request').links).toEqual(
      expect.arrayContaining([linkKey.claudeSession('s8'), linkKey.slack(thread)])
    )
    expect(board.card('help request').links).not.toContain(linkKey.pr(reviewed))
    expect(board.card('Review: Events').links).toEqual([linkKey.pr(reviewed)])
  })

  it('leaves a short stretch I took off a task off it, though the same window around it is on one', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const screen = { bundleId: 'com.apple.ScreenSharing', name: 'Screen Sharing' }
    board.board.actions.setSettings({ windowTitles: true })
    const sharing = [appFocus(screen), windowTitle(screen, 'MacBook Pro')]
    await board.at(time(9, 0), ...sharing)
    await board.at(time(9, 10), appFocus(SLACK_APP))
    const first = board.snapshot().spans.find((span) => span.start === time(9, 0))
    const exporting = board.board.actions.addCard({ title: 'Export' })
    board.board.actions.linkTime({ spanId: first?.id ?? '', cardId: exporting.id })
    await board.at(time(9, 12), ...sharing)
    await board.at(time(9, 14), appFocus(SLACK_APP))
    await board.at(time(9, 15))
    const back = (): Span | undefined =>
      board.snapshot().spans.find((span) => span.start === time(9, 12))
    // The rule: a short stretch in the same window as time on a task was that task.
    expect(back()?.cardId).toBe(exporting.id)

    board.board.actions.unlinkTime({ spanId: back()?.id ?? '' })
    await board.at(time(9, 16))
    await board.at(time(9, 20), appFocus(SLACK_APP))

    expect(back()?.cardId).toBeNull()
  })

  it('opens the herdr tab a linked session runs in, while it is open', async () => {
    const opened: { workspaceId: string; tabId: string }[] = []
    const board = await harness({
      start: time(9, 0),
      openHerdrTab: (tab) => {
        opened.push(tab)
        return Promise.resolve()
      }
    })
    h = board
    const url = 'https://github.com/example/app/pull/512'
    const checking = pane({
      tabId: 't5',
      tabLabel: 'search',
      agent: 'claude',
      agentStatus: 'idle',
      agentSessionId: 's5'
    })
    await board.at(
      time(9, 0),
      githubPr({ isMine: false, reviewAskedOfMe: true, url, number: 512, title: 'Events' }),
      herdrPanes([checking]),
      claudeSession({ sessionId: 's5', prompts: [`check PR ${url}`] })
    )
    const key = linkKey.claudeSession('s5')
    expect(board.snapshot().links?.find((link) => link.key === key)?.pane).toEqual({
      workspaceId: 'w1',
      tabId: 't5',
      tab: 'search',
      name: null,
      status: 'idle'
    })
    await board.board.actions.openInHerdr({ key })
    expect(opened).toEqual([{ workspaceId: 'w1', tabId: 't5' }])

    await board.at(time(9, 5), herdrPaneClosed(checking))
    expect(board.snapshot().links?.find((link) => link.key === key)?.pane ?? null).toBeNull()
    await expect(board.board.actions.openInHerdr({ key })).rejects.toThrow('can not open herdr')
  })

  it('resumes a closed linked session where it ran, in a new workspace when that is gone', async () => {
    const resumed: unknown[] = []
    const board = await harness({
      start: time(9, 0),
      openClaudePane: (options) => {
        resumed.push(options)
        return Promise.resolve({
          workspaceId: 'w2',
          tabId: 'w2:t1',
          paneId: 'w2:p1',
          sessionId: 's5b'
        })
      },
      sessionKept: (sessionId) => sessionId === 's5'
    })
    h = board
    const checking = pane({
      workspaceLabel: 'acme',
      tabId: 't5',
      tabLabel: 'search',
      paneLabel: 'checks',
      agent: 'claude',
      agentStatus: 'idle',
      agentSessionId: 's5'
    })
    const url = 'https://github.com/example/app/pull/512'
    await board.at(
      time(9, 0),
      githubPr({ isMine: false, reviewAskedOfMe: true, url, number: 512, title: 'Events' }),
      herdrPanes([checking]),
      agentStatus(checking, 'idle', 'working'),
      claudeSession({ sessionId: 's5', prompts: [`check PR ${url}`] })
    )
    const key = linkKey.claudeSession('s5')
    const card = board.snapshot().cards.find((c) => c.links.includes(key))
    expect(card).toBeDefined()
    await board.at(time(9, 5), herdrPaneClosed(checking))
    expect(board.snapshot().links?.find((link) => link.key === key)?.resumable).toBe(true)

    await board.board.actions.openInHerdr({ key })

    expect(resumed).toEqual([
      expect.objectContaining({
        workspaceId: null,
        workspaceLabel: 'acme',
        tabId: null,
        tabName: 'search',
        paneName: 'checks',
        resume: 's5'
      })
    ])
    // Claude Code gave the resumed session a new id: the card follows it too.
    expect(board.card(card!.title).links).toContain(linkKey.claudeSession('s5b'))
  })

  it('links the session that was working once the pane names it, even after it started', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const started = pane({ tabLabel: 'quick ask', agentSessionId: null })
    await board.at(time(9, 0), appFocus(SLACK_APP), agentStatus(started, 'working', 'idle'))
    expect(board.card('quick ask').links).not.toContain(linkKey.claudeSession('s7'))

    await board.at(time(9, 1), agentStatus({ ...started, agentSessionId: 's7' }, 'done', 'working'))

    expect(board.card('quick ask').links).toContain(linkKey.claudeSession('s7'))
  })

  it("does not put a new session on the card of the pane's last session", async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const first = pane({ tabLabel: 'review', agentSessionId: 's0' })
    await board.at(time(9, 0), appFocus(SLACK_APP), agentStatus(first, 'working', 'idle'))
    await board.at(time(9, 5), agentStatus(first, 'done', 'working'))
    expect(board.card('review').links).toContain(linkKey.claudeSession('s0'))

    const next = { ...first, agentSessionId: 's1' }
    await board.at(time(9, 10), claudeSession({ sessionId: 's1', title: 'Export SDK docs' }))
    await board.at(time(9, 10, 1), agentStatus(next, 'working', 'idle'))
    expect(board.card('Export SDK docs').links).toEqual([linkKey.claudeSession('s1')])
  })

  it('keeps the branch as the link for a worktree only one tab uses', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const worktree = `${REPO}-wt`
    const solo = pane({
      cwd: worktree,
      repoPath: worktree,
      branch: 'feature/solo',
      tabLabel: 'solo'
    })
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(solo))
    await board.at(time(9, 0, 1), agentStatus(solo, 'working', 'idle'))

    expect(board.card('solo').links).toContain(linkKey.branch(worktree, 'feature/solo'))
  })

  it('asks for me when an agent is blocked, but not when I watch it finish', async () => {
    const board = await onSearch()
    await board.at(time(9, 5), agentStatus(syncPane, 'working', 'idle'))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')

    await board.at(time(9, 10), agentStatus(syncPane, 'done', 'working'))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('focused')

    await board.at(time(9, 20), herdrFocus(popup))
    await board.at(time(9, 25), agentStatus(popup, 'working', 'idle'))
    await board.at(time(9, 30), herdrFocus(syncPane))
    await board.at(time(9, 35), agentStatus(popup, 'blocked', 'working'))
    expect(board.card('popup').lane).toBe('waiting_me')
    expect(board.trail('popup').at(-1)).toBe(
      'Moved to Waiting for me: the agent in herdr tab "popup" is waiting for your answer'
    )
  })
})

function selfNote(text: string): ReturnType<typeof slackMessage> {
  return slackMessage({
    authorIsMe: true,
    isSelfNote: true,
    isDm: true,
    text,
    permalink: 'https://example.slack.com/archives/D1/p1'
  })
}

describe('pull requests, tickets and Slack', () => {
  const popupBranch = pane({ branch: 'fix/hide-popup-window', tabLabel: null })

  it('keeps a card open when one of its PRs merges and another is still open', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const analytics = 'https://github.com/example/app/pull/512'
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(popupBranch))
    await board.at(time(9, 5), herdrFocus(syncPane))
    await board.at(time(9, 10), githubPr())
    const title = 'Hide popup window'
    await board.at(
      time(9, 15),
      githubPr({
        url: analytics,
        repo: 'example/app',
        number: 512,
        title: 'Retry failed uploads',
        isMine: false,
        reviewAskedOfMe: true
      })
    )
    board.board.actions.linkCard({ cardId: board.card(title).id, key: linkKey.pr(analytics) })

    await board.at(time(12, 0), githubPr({ state: 'merged' }))

    expect(board.card(title).column).toBe('in_progress')
    expect(board.trail(title).at(-1)).not.toContain('was merged')
  })

  it('links my PR to the card of its branch and follows its state', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(popupBranch))
    await board.at(time(9, 5), herdrFocus(syncPane))
    await board.at(time(9, 10), githubPr())

    const title = 'Hide popup window'
    expect(board.card(title).links).toContain(
      linkKey.pr('https://github.com/example/acme-app/pull/330')
    )
    expect(board.card(title).lane).toBe('waiting_others')
    expect(board.trail(title).slice(-2)).toEqual([
      'Linked PR #330: it was opened from this branch',
      'Moved to Waiting on others: your PR #330 waits for review, with nothing for you to do'
    ])

    await board.at(time(10, 0), githubPr({ ci: 'failing' }))
    expect(board.card(title).lane).toBe('waiting_me')
    expect(board.trail(title).at(-1)).toBe('Moved to Waiting for me: CI is failing on your PR #330')

    board.board.actions.moveCard({ cardId: board.card(title).id, column: 'today', lane: null })
    await board.at(time(10, 30))
    expect(board.card(title).column).toBe('today')
    // An approval came after my move: the PR's state wins again.
    await board.at(time(11, 0), githubPr({ ci: 'passing', reviewState: 'approved' }))
    expect(board.card(title).column).toBe('in_progress')

    await board.at(time(12, 0), githubPr({ state: 'merged' }))
    expect(board.card(title)).toMatchObject({ column: 'done', doneAt: time(12, 0) })
    expect(board.trail(title).at(-1)).toBe('Done: PR #330 was merged')
  })

  it('makes a card for a review asked of me', async () => {
    const board = await onSearch()

    await board.at(
      time(10, 0),
      githubPr({
        url: 'https://github.com/example/sdk/pull/234',
        repo: 'example/sdk',
        number: 234,
        title: 'Export SDK',
        branch: 'export/sdk',
        author: 'alice',
        isMine: false,
        reviewAskedOfMe: true
      })
    )

    expect(board.card('Review: Export SDK')).toMatchObject({
      column: 'in_progress',
      lane: 'waiting_me'
    })
    expect(board.trail('Review: Export SDK')).toEqual([
      'Created: a review was asked of you on PR #234'
    ])
  })

  it("never moves my own card when someone else's PR on the same ticket is reviewed or merged", async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const mine = 'ABC-101 Sync timeout'
    const review = {
      url: 'https://github.com/example/sdk/pull/234',
      repo: 'example/sdk',
      number: 234,
      title: '[ABC-101] Retry the sync',
      branch: 'fix/ABC-101-retry',
      author: 'alice',
      isMine: false
    }
    await board.at(time(10, 0), githubPr({ ...review, reviewAskedOfMe: true }))
    const reviewCard = 'Review: [ABC-101] Retry the sync'
    expect(board.card(reviewCard).lane).toBe('waiting_me')
    expect(board.card(mine).links).not.toContain(linkKey.pr(review.url))

    await board.at(time(10, 30), githubPr({ ...review, reviewAskedOfMe: false }))
    expect(board.card(reviewCard).column).toBe('done')
    expect(board.card(mine).column).toBe('in_progress')

    await board.at(
      time(11, 0),
      githubPr({ ...review, url: `${review.url}0`, number: 40340, state: 'merged' })
    )
    expect(board.card(mine).column).toBe('in_progress')
  })

  it('does not close a card linked to my PR only by its ticket', async () => {
    const board = await onSearch()
    const ticket = board.board.actions.addCard({
      title: 'Ticket work',
      column: 'today',
      lane: null
    })
    board.board.actions.linkCard({ cardId: ticket.id, key: linkKey.ticket('ABC-77') })
    const pr = {
      url: 'https://github.com/example/other/pull/9',
      repo: 'example/other',
      number: 9,
      title: '[ABC-77] First part',
      branch: 'fix/ABC-77-first'
    }
    await board.at(time(10, 0), githubPr(pr))
    await board.at(time(10, 30), githubPr({ ...pr, state: 'merged' }))

    expect(board.card('Ticket work').column).toBe('today')
  })

  it('reopens a review card when a review is asked of me again', async () => {
    const board = await onSearch()
    const review = {
      url: 'https://github.com/example/sdk/pull/234',
      repo: 'example/sdk',
      number: 234,
      title: 'Export SDK',
      branch: 'export/sdk',
      author: 'alice',
      isMine: false
    }
    await board.at(time(10, 0), githubPr({ ...review, reviewAskedOfMe: true }))
    await board.at(time(10, 30), githubPr({ ...review, reviewAskedOfMe: false }))
    expect(board.card('Review: Export SDK').column).toBe('done')

    await board.at(time(11, 0), githubPr({ ...review, reviewAskedOfMe: true, reviewers: ['me'] }))
    expect(board.card('Review: Export SDK')).toMatchObject({
      column: 'in_progress',
      lane: 'waiting_me'
    })
    expect(board.trail('Review: Export SDK').at(-1)).toBe(
      'Moved to Waiting for me: a review was asked of you again on PR #234'
    )
  })

  it('keeps a review card I dismissed away, until the review is asked of me again', async () => {
    const board = await onSearch()
    const review = {
      url: 'https://github.com/example/sdk/pull/234',
      repo: 'example/sdk',
      number: 234,
      title: 'Export SDK',
      branch: 'export/sdk',
      author: 'alice',
      isMine: false,
      reviewAskedOfMe: true
    }
    await board.at(time(10, 0), githubPr(review))
    board.board.actions.dismissAsk(board.card('Review: Export SDK').id)

    // A new push: the review is still asked of me, as when I dismissed it.
    await board.at(time(10, 30), githubPr({ ...review, ci: 'pending' }))
    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('Review: Export SDK')

    await board.at(time(11, 0), githubPr({ ...review, reviewAskedOfMe: false }))
    await board.at(time(11, 30), githubPr({ ...review, reviewers: ['me'] }))
    expect(board.card('Review: Export SDK').lane).toBe('waiting_me')
  })

  it('does not bring back my own PR card I dismissed when the PR changes', async () => {
    const board = await onSearch()
    const old = { url: 'https://github.com/me/old/pull/3', repo: 'me/old', number: 3 }
    await board.at(time(10, 0), githubPr({ ...old, title: 'Old experiment' }))
    board.board.actions.dismissAsk(board.card('Old experiment').id)

    await board.at(time(10, 30), githubPr({ ...old, title: 'Old experiment', ci: 'failing' }))

    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('Old experiment')
  })

  it('moves a review card to Done once my review is in, and a closed PR to Done', async () => {
    const board = await onSearch()
    const review = {
      url: 'https://github.com/example/sdk/pull/234',
      repo: 'example/sdk',
      number: 234,
      title: 'Export SDK',
      branch: 'export/sdk',
      author: 'alice',
      isMine: false
    }
    await board.at(time(10, 0), githubPr({ ...review, reviewAskedOfMe: true }))
    await board.at(time(10, 30), githubPr({ ...review, reviewAskedOfMe: false }))

    expect(board.card('Review: Export SDK').column).toBe('done')
    expect(board.trail('Review: Export SDK').at(-1)).toBe('Done: your review is in on PR #234')

    await board.at(time(11, 0), githubPr())
    expect(board.card('Hide the popup window').column).toBe('in_progress')
    await board.at(time(11, 30), githubPr({ state: 'closed' }))
    expect(board.card('Hide the popup window').column).toBe('done')
    expect(board.trail('Hide the popup window').at(-1)).toBe(
      'Done: PR #330 was closed without merging'
    )
  })

  it('leaves a PR that never asked me for a review where it is', async () => {
    const board = await onSearch()
    const card = board.board.actions.addCard({
      title: 'Look at the SDK',
      column: 'today',
      lane: null
    })
    board.board.actions.linkCard({
      cardId: card.id,
      key: 'pr:https://github.com/example/sdk/pull/1'
    })
    await board.at(
      time(10, 0),
      githubPr({
        url: 'https://github.com/example/sdk/pull/1',
        number: 1,
        isMine: false,
        author: 'alice'
      })
    )
    expect(board.card('Look at the SDK').column).toBe('today')
  })

  it('moves a card to Done when its Jira ticket is done', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))

    await board.at(time(10, 0), jiraIssue('ABC-101', 'in_progress', 'In Progress'))
    expect(board.card('ABC-101 Sync timeout').column).toBe('in_progress')
    await board.at(time(11, 0), jiraIssue('ABC-101', 'done', 'Released'))

    expect(board.card('ABC-101 Sync timeout').column).toBe('done')
    expect(board.trail('ABC-101 Sync timeout').at(-1)).toBe('Done: ABC-101 went to Released')
  })

  it('joins the card that shares a ticket instead of making another', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), selfNote('Look at ABC-101 before standup'))
    expect(board.card('Look at ABC-101 before standup').column).toBe('today')

    await board.at(time(9, 10), appFocus(GHOSTTY), herdrFocus(syncPane))
    await board.at(time(9, 20))

    const cards = board.snapshot().cards
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ title: 'Look at ABC-101 before standup', lane: 'focused' })
    expect(cards[0].links).toContain(linkKey.branch(REPO, 'fix/ABC-101-sync-timeout'))
    expect(board.trail('Look at ABC-101 before standup')).toEqual([
      'Created: a note you sent yourself in Slack',
      'Linked fix/ABC-101-sync-timeout: you were on it in Ghostty on fix/ABC-101-sync-timeout',
      "Moved to Focused: you've been in Ghostty on fix/ABC-101-sync-timeout for 2 min"
    ])
    expect(board.snapshot().now?.cardId).toBe(cards[0].id)
  })

  it('merges two cards that turn out to be the same work', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), selfNote('Look at ABC-101 before standup'))
    await board.at(time(9, 5), githubPr({ title: 'Retry the sync', branch: 'fix/retry' }))
    expect(board.snapshot().cards).toHaveLength(2)

    await board.at(time(9, 10), githubPr({ title: 'ABC-101 Retry the sync', branch: 'fix/retry' }))

    const cards = board.snapshot().cards
    expect(cards).toHaveLength(1)
    expect(cards[0].links).toEqual(
      expect.arrayContaining([
        linkKey.ticket('ABC-101'),
        linkKey.pr('https://github.com/example/acme-app/pull/330')
      ])
    )
    expect(board.trail('Look at ABC-101 before standup')).toContain(
      'Merged with "Retry the sync": both are about PR #330'
    )
  })

  it('does not merge cards when I locked their links', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    const note = board.board.actions.addCard({ title: 'Search work', column: 'today', lane: null })
    board.board.actions.linkCard({ cardId: note.id, key: linkKey.ticket('ABC-101') })

    await board.at(time(9, 10), appFocus(GHOSTTY), herdrFocus(syncPane))
    await board.at(time(9, 20))

    expect(board.snapshot().cards).toHaveLength(1)
    expect(board.snapshot().now?.cardId).toBe(note.id)
  })

  it('moves a card that waits on others back to me when someone replies in its thread', async () => {
    const board = await onSearch()
    await board.at(time(9, 5))
    const card = board.card('ABC-101 Sync timeout')
    const thread = 'https://example.slack.com/archives/C1/p1764150000000100'
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.slack(thread) })
    board.board.actions.moveCard({ cardId: card.id, column: 'in_progress', lane: 'waiting_others' })
    // The reply came after my move, so my place for the card no longer holds.
    await board.at(time(10, 0), slackMessage({ permalink: thread }))
    expect(board.card('ABC-101 Sync timeout').lane).toBe('waiting_me')
  })

  it('makes a card for a Chrome PR page I stay on, named after the PR', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(
      time(9, 0),
      appFocus(CHROME),
      chromeTab(
        'https://github.com/example/sdk/pull/234/files',
        'Export SDK by alice · Pull Request #234 · example/sdk'
      )
    )
    await board.at(time(9, 3))

    expect(board.card('Export SDK')).toMatchObject({ lane: 'focused' })
    expect(board.card('Export SDK').links).toEqual([
      linkKey.pr('https://github.com/example/sdk/pull/234')
    ])
    expect(board.snapshot().now?.label).toBe('Google Chrome · PR #234')
  })
})

describe('ticket keys', () => {
  const docs = (path: string, title: string): BoardEventInput[] => [
    appFocus(CHROME),
    chromeTab(`https://docs.example.com/${path}`, title)
  ]
  const ticketsOf = (board: Harness): string[] =>
    board
      .snapshot()
      .cards.flatMap((card) => card.links)
      .filter((key) => key.startsWith('ticket:'))

  it('only takes keys with a known prefix as tickets, not COVID-19 or UTF-8', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), ...docs('a', 'UTF-8, ISO-8601 and COVID-19 notes'))
    await board.at(time(9, 3), ...docs('b', 'XYZ-12 Saved filters'))
    await board.at(time(9, 6))

    expect(ticketsOf(board)).toEqual(['ticket:XYZ-12'])
  })

  it('learns prefixes from Jira issues, branches I work on and the settings, across restarts', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), jiraIssue('MOB-3', 'in_progress', 'In Progress'))
    await board.at(time(9, 0, 1), gitBranch('feature/WEB-7-search', 'main'))
    board.board.actions.setSettings({ ticketPrefixes: ['ABC', 'XYZ', 'OPS'] })
    await board.restart(time(9, 1))

    await board.at(time(9, 1), ...docs('a', 'MOB-3 crash on start'))
    await board.at(time(9, 4), ...docs('b', 'WEB-7 search spec'))
    await board.at(time(9, 7), ...docs('c', 'OPS-1 runbook'))
    await board.at(time(9, 10))

    expect(ticketsOf(board).sort()).toEqual(
      expect.arrayContaining(['ticket:MOB-3', 'ticket:OPS-1', 'ticket:WEB-7'])
    )
  })
})

describe('journal goals', () => {
  it('makes one card per goal, keeps it across journal events, and drops a removed one', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board

    await board.at(time(8, 0), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    await board.at(time(8, 5), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    expect(board.snapshot().cards.map((card) => card.title)).toEqual([
      'Plan the sprint demo',
      'Write the Board doc'
    ])
    expect(board.trail('Plan the sprint demo')).toEqual(["Created: a goal in today's journal note"])

    await board.at(time(8, 10), journalGoals(['[x] Plan the sprint demo']))
    expect(board.snapshot().cards.map((card) => [card.title, card.column])).toEqual([
      ['Plan the sprint demo', 'done']
    ])
  })

  it('makes a card again for a goal I remove and then add back, and drops goals when all go', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board
    await board.at(time(8, 0), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    await board.at(time(8, 5), journalGoals(['Plan the sprint demo']))
    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Plan the sprint demo'])

    await board.at(time(8, 10), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    expect(board.snapshot().cards.map((card) => card.title)).toEqual([
      'Plan the sprint demo',
      'Write the Board doc'
    ])

    await board.at(time(8, 15), journalGoals([]))
    expect(board.snapshot().cards).toEqual([])
  })

  it('reads the latest goals of today again after a restart, even after many events', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board
    await board.at(time(8, 0), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    const many = Array.from({ length: 10_050 }, (_, i) => ({
      ...appFocus(i % 2 === 0 ? SLACK_APP : GHOSTTY),
      ts: time(8, 1) + i
    }))
    await board.at(time(8, 1), ...many)
    await board.at(time(8, 5), journalGoals(['Plan the sprint demo']), appFocus(STUDIO))
    await board.at(time(8, 6))
    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Plan the sprint demo'])

    await board.restart(time(8, 6, 10))

    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Plan the sprint demo'])
    expect(board.snapshot().now?.label).toBe('Android Studio')
  }, 30_000)

  it('does not bring back a goal card I dismissed while the goal stays', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board
    await board.at(time(8, 0), journalGoals(['Plan the sprint demo']))
    board.board.actions.dismissAsk(board.card('Plan the sprint demo').id)

    await board.at(time(8, 5), journalGoals(['Plan the sprint demo', 'Write the Board doc']))
    await board.restart(time(8, 5, 10))

    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Write the Board doc'])
  })

  it('lets a goal join the card of its work, by ticket or by most of its words', async () => {
    const board = await onSearch()
    await board.at(
      time(9, 5),
      githubPr({
        url: 'https://github.com/example/app/pull/189',
        number: 189,
        title: 'Add end-to-end tests for saved filters',
        branch: 'search-filters'
      })
    )
    await board.at(
      time(9, 10),
      journalGoals([
        'Search revamp | Saved filters end-to-end tests follow up',
        'ABC-101 ship it',
        'Onboarding | PR reviews'
      ])
    )

    expect(board.snapshot().cards.map((card) => card.title)).toEqual([
      'ABC-101 Sync timeout',
      'Add end-to-end tests for saved filters',
      'Onboarding | PR reviews'
    ])
    expect(board.trail('Add end-to-end tests for saved filters').at(-1)).toBe(
      'Joined the goal "Search revamp | Saved filters end-to-end tests follow up" in today\'s journal note'
    )

    // Removing the goal never dismisses the card of the work it joined.
    await board.at(time(9, 20), journalGoals(['[x] ABC-101 ship it']))
    expect(board.card('ABC-101 Sync timeout').column).toBe('done')
    expect(board.card('Add end-to-end tests for saved filters').column).toBe('in_progress')
  })

  it('joins a goal card to work that gets its card after the note', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board
    await board.at(time(8, 0), journalGoals(['Search revamp | Saved filters end-to-end tests']))
    await board.at(
      time(8, 5),
      githubPr({
        url: 'https://github.com/example/app/pull/189',
        number: 189,
        title: 'Add end-to-end tests for saved filters',
        branch: 'search-filters'
      })
    )

    expect(board.snapshot().cards.map((card) => card.title)).toEqual([
      'Add end-to-end tests for saved filters'
    ])
    await board.at(time(8, 10), journalGoals(['Search revamp | Saved filters end-to-end tests']))
    expect(board.snapshot().cards).toHaveLength(1)
  })

  it('keeps a removed goal whose card I already worked on', async () => {
    const board = await harness({ start: time(8, 0) })
    h = board
    await board.at(time(8, 0), journalGoals(['Plan the sprint demo']))
    board.board.actions.renameCard({ cardId: board.card('Plan the sprint demo').id, title: 'Demo' })

    await board.at(time(8, 10), journalGoals([]))

    expect(board.card('Demo').column).toBe('today')
  })
})

describe('day rollover', () => {
  it('keeps open cards from yesterday, marked so, and shows only today in Done', async () => {
    const board = await onSearch()
    await board.at(time(9, 10), journalGoals(['Plan the sprint demo', '[x] Send the invoice']))
    await board.at(time(18, 0), appFocus(SLACK_APP))
    await board.at(time(18, 30))

    await board.at(time(9, 0, 0, 27), journalGoals(['Plan the sprint demo'], '2026-11-27'))

    const tomorrow = board.snapshot()
    expect(tomorrow.date).toBe('2026-11-27')
    expect(tomorrow.cards.map((card) => [card.title, card.fromYesterday])).toEqual([
      ['ABC-101 Sync timeout', true],
      ['Plan the sprint demo', true]
    ])
    expect(board.snapshot(time(12, 0)).cards.map((card) => [card.title, card.column])).toEqual([
      ['ABC-101 Sync timeout', 'in_progress'],
      ['Plan the sprint demo', 'today'],
      ['Send the invoice', 'done']
    ])
  })
})

describe('labels', () => {
  it('labels cards where the rules can tell, and sums my time per label', async () => {
    const board = await onSearch()
    await board.at(time(9, 2))
    expect(board.card('ABC-101 Sync timeout').label).toBe('development')

    await board.at(
      time(10, 0),
      githubPr({
        url: 'https://github.com/example/sdk/pull/234',
        number: 234,
        title: 'Export SDK',
        branch: 'export/sdk',
        author: 'alice',
        isMine: false,
        reviewAskedOfMe: true
      }),
      appFocus(SLACK_APP)
    )
    expect(board.card('Review: Export SDK').label).toBe('code-review')

    await board.at(time(10, 30))
    expect(board.snapshot().timeByLabel).toEqual([
      { label: 'development', ms: 60 * MINUTE },
      // Slack is a work app: time there on no card is still work.
      { label: 'work-no-card', ms: 30 * MINUTE }
    ])
  })
})

describe('meetings', () => {
  const MEETING = 'All hands - November 2026'

  async function inTeams(): Promise<Harness> {
    const board = await harness({ start: time(9, 0) })
    h = board
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(time(9, 0), appFocus(TEAMS), windowTitle(TEAMS, 'Calendar'))
    return board
  }

  it('leaves a work card that a meeting was linked to open when I leave the meeting', async () => {
    const board = await inTeams()
    await board.at(time(9, 5), windowTitle(TEAMS, MEETING))
    await board.at(time(9, 7))
    const card = board.card(MEETING)
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.ticket('ABC-456') })

    await board.at(time(9, 20), appFocus(SLACK_APP))
    await board.at(time(9, 23))

    expect(board.card(MEETING)).toMatchObject({ column: 'in_progress', lane: 'waiting_me' })
  })

  it('makes one Meeting card for every stretch of a Teams meeting, Done while I am out of it', async () => {
    const board = await inTeams()
    await board.at(time(9, 5), windowTitle(TEAMS, MEETING))
    await board.at(time(9, 7))

    const card = board.card(MEETING)
    expect(card).toMatchObject({ column: 'in_progress', lane: 'focused', label: 'meeting' })
    expect(card.links).toEqual([linkKey.meeting(MEETING, '2026-11-26')])
    expect(board.trail(MEETING)[0]).toBe(`Created: you've been in the meeting "${MEETING}"`)

    await board.at(time(9, 20), appFocus(SLACK_APP))
    await board.at(time(9, 23))
    expect(board.card(MEETING).column).toBe('done')
    expect(board.trail(MEETING).at(-1)).toBe('Done: you left the meeting')

    await board.at(time(9, 30), appFocus(TEAMS), windowTitle(TEAMS, MEETING))
    await board.at(time(9, 33))
    expect(board.card(MEETING).lane).toBe('focused')
    expect(board.snapshot().cards.filter((each) => each.label === 'meeting')).toHaveLength(1)

    await board.at(time(9, 40), windowTitle(TEAMS, 'Calendar'))
    expect(board.snapshot().timeByLabel).toContainEqual({ label: 'meeting', ms: 25 * MINUTE })
  })

  it('does not take Teams views, chats or the lobby for meetings', async () => {
    const board = await inTeams()
    for (const [minute, title] of [
      [5, 'Chat | Alice | Microsoft Teams'],
      [10, 'Meeting join | Microsoft Teams meeting'],
      [15, 'Microsoft Teams'],
      [20, 'Activity | Microsoft Teams']
    ] as const) {
      await board.at(time(9, minute), windowTitle(TEAMS, title))
    }
    await board.at(time(9, 30))

    expect(board.snapshot().cards).toEqual([])
  })

  it('ends a meeting I never left once its day is over', async () => {
    const board = await inTeams()
    await board.at(time(9, 5), windowTitle(TEAMS, MEETING))
    await board.at(time(9, 7))
    board.power.emit('lock-screen')
    await board.at(time(8, 0, 0, 27))

    expect(board.card(MEETING).column).toBe('done')
    expect(board.trail(MEETING).at(-1)).toBe('Done: the meeting was on 2026-11-26')
  })
})

describe('calendar meetings', () => {
  const PLANNING = 'Sprint planning'
  const DOCS = chromeTab('https://example.com/docs', 'Docs')
  const CHECK_MS = 15_000

  async function inChrome(...events: ReturnType<typeof calendarEvent>[]): Promise<Harness> {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(CHROME), DOCS, calendarAgenda(events))
    return board
  }

  /** No keyboard or mouse input from `from` until `until`, then input again. */
  async function sitStill(board: Harness, from: number, until: number): Promise<void> {
    await board.at(from)
    for (let at = from + CHECK_MS; at < until; at += CHECK_MS) {
      board.power.idleSeconds = (at - from) / 1000
      await board.at(at)
    }
    board.power.idleSeconds = 0
    await board.at(until)
  }

  function mySpans(board: Harness): [string, string, string, string][] {
    const clock = (ms: number | null): string =>
      ms === null ? 'now' : new Date(ms).toTimeString().slice(0, 5)
    return board
      .snapshot()
      .spans.filter((span) => span.kind !== 'agent')
      .map((span) => [span.kind, span.label, clock(span.start), clock(span.end)])
  }

  it('sends a meeting card to Today, not Done, when I move on before the meeting starts', async () => {
    const board = await inChrome(calendarEvent(PLANNING, time(14, 0), time(15, 0)))
    const card = board.board.actions.addCard({ title: PLANNING, column: 'today' })
    board.board.actions.linkCard({ cardId: card.id, key: linkKey.meeting(PLANNING, '2026-11-26') })
    board.board.actions.moveCard({ cardId: card.id, column: 'in_progress', lane: 'focused' })
    await board.at(time(10, 0))

    expect(board.card(PLANNING)).toMatchObject({ column: 'today', lane: null })
    expect(board.trail(PLANNING).at(-1)).toMatch(/^Paused 09:0\d: the meeting starts at 14:00$/)

    await board.at(time(14, 30))
    board.board.actions.moveCard({ cardId: card.id, column: 'in_progress', lane: 'focused' })
    await board.at(time(14, 35))
    expect(board.card(PLANNING).column).toBe('done')
    expect(board.trail(PLANNING).at(-1)).toBe('Done: you left the meeting')
  })

  it('counts time with no input during a meeting as the meeting, on its card', async () => {
    const board = await inChrome(calendarEvent(PLANNING, time(10, 0), time(10, 30)))
    await sitStill(board, time(9, 58), time(10, 30))
    await board.at(time(10, 35))

    expect(mySpans(board)).toEqual([
      ['me', 'Google Chrome · Docs', '09:00', '10:00'],
      ['me', `Meeting · ${PLANNING}`, '10:00', '10:30'],
      ['me', 'Google Chrome · Docs', '10:30', 'now']
    ])
    const card = board.card(PLANNING)
    expect(card).toMatchObject({ label: 'meeting' })
    expect(card.links).toEqual([linkKey.meeting(PLANNING, '2026-11-26')])
    expect(board.snapshot().timeByCard).toContainEqual({
      cardId: card.id,
      ms: 30 * MINUTE,
      agentMs: 0
    })
    expect(board.snapshot().timeByApp).toContainEqual({ app: 'Meeting', ms: 30 * MINUTE })
  })

  it('joins the card of the Teams window of the same meeting', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(
      time(9, 0),
      appFocus(TEAMS),
      windowTitle(TEAMS, 'Calendar'),
      calendarAgenda([calendarEvent(PLANNING, time(10, 0), time(10, 30))])
    )
    await board.at(time(10, 0), windowTitle(TEAMS, PLANNING))
    await sitStill(board, time(10, 5), time(10, 30))
    await board.at(time(10, 30), appFocus(CHROME), DOCS)
    await board.at(time(10, 35))

    expect(board.snapshot().cards.filter((card) => card.label === 'meeting')).toHaveLength(1)
    expect(board.snapshot().timeByCard).toContainEqual({
      cardId: board.card(PLANNING).id,
      ms: 30 * MINUTE,
      agentMs: 0
    })
  })

  it('still counts a lock during a meeting as away', async () => {
    const board = await inChrome(calendarEvent(PLANNING, time(10, 0), time(10, 30)))
    await sitStill(board, time(9, 58), time(10, 10))
    board.power.idleSeconds = 13 * 60
    board.power.emit('lock-screen')
    await board.at(time(10, 20))
    board.power.idleSeconds = 0
    board.power.emit('unlock-screen')
    await board.at(time(10, 25))

    expect(mySpans(board)).toEqual([
      ['me', 'Google Chrome · Docs', '09:00', '10:00'],
      ['me', `Meeting · ${PLANNING}`, '10:00', '10:10'],
      ['away', 'Away', '10:10', '10:20'],
      ['me', 'Google Chrome · Docs', '10:20', 'now']
    ])
  })

  it('does not count all-day, declined, free or tentatively answered events as meetings', async () => {
    const board = await inChrome(
      calendarEvent('Company offsite', time(0, 0), time(0, 0, 0, 27), { allDay: true }),
      calendarEvent(PLANNING, time(10, 0), time(10, 30), { myResponse: 'declined' }),
      calendarEvent('Focus time', time(10, 30), time(11, 0), { availability: 'free' }),
      calendarEvent('Maybe lunch talk', time(10, 30), time(11, 0), { myResponse: 'tentative' }),
      calendarEvent('Design review', time(11, 0), time(11, 30))
    )
    await sitStill(board, time(9, 58), time(11, 40))
    await board.at(time(11, 45))

    expect(mySpans(board)).toEqual([
      ['me', 'Google Chrome · Docs', '09:00', '09:58'],
      ['away', 'Away', '09:58', '11:00'],
      ['me', 'Meeting · Design review', '11:00', '11:30'],
      ['away', 'Away', '11:30', '11:40'],
      ['me', 'Google Chrome · Docs', '11:40', 'now']
    ])
    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Design review'])
  })

  it('counts an unanswered invite Exchange shows as tentative, but not one Exchange renamed "Canceled:"', async () => {
    const board = await inChrome(
      calendarEvent('Team sync', time(10, 0), time(10, 30), {
        availability: 'tentative',
        myResponse: null
      }),
      calendarEvent('Canceled: Planning', time(11, 0), time(11, 30), {
        availability: 'unknown',
        myResponse: 'accepted'
      })
    )
    await sitStill(board, time(9, 58), time(11, 40))
    await board.at(time(11, 45))

    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Team sync'])
  })
})
