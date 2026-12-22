import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_BOARD_SETTINGS,
  boardDay,
  linkKey,
  type BoardEvent,
  type Span
} from '@shared/board'
import { REASONER_MAX_RUNS_PER_HOUR } from '.'
import { sharedTitle } from './reasoner'
import { MAX_ACTIVITY, MAX_TIMELINE, activityLines, timelineEntries } from './reasonerContext'
import {
  CHROME,
  GHOSTTY,
  MINUTE,
  ONE_PASSWORD,
  SLACK_APP,
  STUDIO,
  DAYBREAK,
  agentStatus,
  appFocus,
  calendarAgenda,
  calendarEvent,
  claudeSession,
  chromeTab,
  fakeClaude,
  gitBranch,
  herdrPanes,
  ideProjects,
  githubPr,
  harness,
  herdrFocus,
  journalGoals,
  pane,
  sessionRepo,
  slackMessage,
  time,
  windowTitle,
  type FakeClaude,
  type Harness
} from './testHarness'

const THREAD = 'https://example.slack.com/archives/C1/p1764150000000100'

const ASK = JSON.stringify({
  changes: [
    {
      op: 'create',
      ref: 'n1',
      title: 'Look at the red iOS job',
      column: 'today',
      isAsk: true,
      links: [linkKey.slack(THREAD), linkKey.slack('https://example.slack.com/made/up')],
      reason: 'Alice asked you in #team-app why the iOS job is red'
    }
  ]
})
const NOTHING = '{"changes": []}'

let h: Harness | undefined
let claudeDir: string | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
  if (claudeDir) await rm(claudeDir, { recursive: true, force: true })
  claudeDir = undefined
})

async function withClaude(answers: string[], start = time(9, 0)): Promise<[Harness, FakeClaude]> {
  claudeDir = await mkdtemp(join(tmpdir(), 'daybreak-reasoner-'))
  const claude = await fakeClaude(claudeDir, answers)
  h = await harness({ start, claude: { routesPath: claude.routesPath } })
  await h.at(start, appFocus(SLACK_APP))
  return [h, claude]
}

/** Waits for the fake claude's run to finish and its result to be stored. */
async function runFinished(board: Harness, runs: number, claude: FakeClaude): Promise<void> {
  await vi.waitFor(async () => expect(await claude.prompts()).toHaveLength(runs), {
    timeout: 5000
  })
  await vi.waitFor(() => expect(board.snapshot().reasoner?.at).toBe(board.clock.now()), {
    timeout: 5000
  })
}

describe('sharedTitle', () => {
  it('drops titles that match an ignore pattern, whatever the case, and cuts long ones', () => {
    expect(sharedTitle('My Bank statements', ['bank'])).toBeNull()
    expect(sharedTitle('Release notes', ['bank', '(broken'])).toBe('Release notes')
    expect(sharedTitle('', [])).toBeNull()
    expect(sharedTitle(null, [])).toBeNull()
    expect(sharedTitle('x'.repeat(200), [])?.length).toBeLessThanOrEqual(120)
  })
})

describe('the agenda', () => {
  it("shows Claude today's meetings, short and without the ones I skip, but keeps them off other cards", async () => {
    const meeting = linkKey.meeting('Sprint planning', '2026-11-26')
    const prep = JSON.stringify({
      changes: [
        {
          op: 'create',
          ref: 'n1',
          title: 'Prepare sprint planning',
          column: 'today',
          isAsk: true,
          links: [linkKey.slack(THREAD), meeting],
          reason: 'Alice asked you to prepare the sprint planning'
        }
      ]
    })
    const [board, claude] = await withClaude([prep])
    const standups = Array.from({ length: 30 }, (_, i) =>
      calendarEvent(`Check-in ${i + 1}`, time(13, i * 2), time(13, i * 2 + 1))
    )

    await board.at(
      time(9, 1),
      calendarAgenda([
        calendarEvent('Sprint planning', time(10, 0), time(10, 30)),
        calendarEvent('Company offsite', time(0, 0), time(0, 0, 0, 27), { allDay: true }),
        calendarEvent('Old roadmap sync', time(11, 0), time(12, 0), { myResponse: 'declined' }),
        calendarEvent('Lunch and learn', time(12, 0), time(13, 0), {
          myResponse: 'tentative',
          organizedByMe: true,
          meetingLink: null,
          attendees: 0
        }),
        ...standups
      ]),
      slackMessage({ text: 'can you prepare the sprint planning?' })
    )
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    expect(prompt).toContain('"agenda": [')
    expect(prompt).toContain(
      JSON.stringify({
        at: '10:00–10:30',
        title: 'Sprint planning',
        meeting,
        organizer: 'Alice',
        people: 6,
        online: 'teams'
      })
    )
    expect(prompt).toContain(
      JSON.stringify({
        at: '12:00–13:00',
        title: 'Lunch and learn',
        meeting: linkKey.meeting('Lunch and learn', '2026-11-26'),
        organizer: 'me',
        tentative: true
      })
    )
    expect(prompt).not.toContain('Company offsite')
    expect(prompt).not.toContain('Old roadmap sync')
    expect(prompt.match(/"at":"\d\d:\d\d–/g)).toHaveLength(20)
    expect(board.card('Prepare sprint planning').links).toEqual([linkKey.slack(THREAD)])
  })
})

describe('the reasoner', () => {
  it('runs 2 min after a Slack message and makes the ask it finds, with only keys it was shown', async () => {
    const [board, claude] = await withClaude([ASK])

    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 2, 59))
    expect(await claude.prompts()).toHaveLength(0)
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const ask = board.card('Look at the red iOS job')
    expect(ask).toMatchObject({ column: 'today', isAsk: true, links: [linkKey.slack(THREAD)] })
    expect(board.snapshot().trail.filter((entry) => entry.cardId === ask.id)).toEqual([
      expect.objectContaining({
        actor: 'claude',
        text: 'Alice asked you in #team-app why the iOS job is red',
        eventIds: [expect.any(String)]
      })
    ])
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, proposed: 1, applied: 1 })
    const [prompt] = await claude.prompts()
    expect(prompt).toContain('why the iOS job is red')
    expect(prompt).toContain(linkKey.slack(THREAD))
  })

  it('runs at once for a PR page it has not seen, which may be what an ask is about', async () => {
    const [board, claude] = await withClaude([NOTHING])
    const pr = 'https://github.com/example/app/pull/341'
    const page = {
      ...chromeTab(pr, 'Upload analytics by ivan · Pull Request #341'),
      keys: [`pr:${pr}`]
    }

    await board.at(time(9, 1), appFocus(CHROME), page)
    await board.at(time(9, 1, 29))
    expect(await claude.prompts()).toHaveLength(0)
    await board.at(time(9, 1, 30))
    await runFinished(board, 1, claude)
    expect((await claude.prompts())[0]).toMatch(new RegExp(`"current": \\{[^}]*"pr:${pr}"`))
    await board.at(time(9, 30), page)
    expect(await claude.prompts()).toHaveLength(1)
  })

  it('stores what each run used, for the Claude use totals', async () => {
    const [board, claude] = await withClaude([ASK])

    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const day = boardDay(time(9, 0))
    expect(board.board.actions.usage({ from: day, to: day })).toEqual({
      totals: [
        {
          day,
          kind: 'reasoner',
          runs: 1,
          inputTokens: 9000,
          outputTokens: 600,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.05
        }
      ],
      runs: [
        expect.objectContaining({
          at: time(9, 3),
          kind: 'reasoner',
          model: 'sonnet',
          durationMs: 40_000,
          status: 'ok'
        })
      ]
    })
  })

  it('runs at once for a Slack message that came soon after I asked for fresh data', async () => {
    const [board, claude] = await withClaude([ASK, NOTHING])

    board.board.actions.refresh(true)
    await board.at(time(9, 1), slackMessage())
    await runFinished(board, 1, claude)
    expect(board.card('Look at the red iOS job')).toMatchObject({ isAsk: true })

    // After the hurry window (5 min), a message waits its 2 min again.
    await board.at(time(9, 10), slackMessage({ ts: '1764150999.0001' }))
    await board.at(time(9, 11, 59))
    expect(await claude.prompts()).toHaveLength(1)
    await board.at(time(9, 12))
    await runFinished(board, 2, claude)
  })

  it('runs a waiting run at once when I ask for fresh data', async () => {
    const [board, claude] = await withClaude([ASK])

    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 2))
    expect(await claude.prompts()).toHaveLength(0)
    board.board.actions.refresh(true)
    await runFinished(board, 1, claude)
    expect(board.clock.now()).toBe(time(9, 2))
  })

  it('runs sonnet with no tools, no MCP servers, behind the guard, and no saved session', async () => {
    const [board, claude] = await withClaude([NOTHING])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const call = JSON.parse(
      (await readFile(join(claudeDir ?? '', 'calls.ndjson'), 'utf8')).split('\n')[0]
    ) as { argv: string[] }
    expect(call.argv).toEqual(expect.arrayContaining(['--model', 'sonnet']))
    expect(call.argv).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk']))
    expect(call.argv).not.toContain('--allowedTools')
    expect(call.argv).toEqual(expect.arrayContaining(['--tools', '']))
    expect(call.argv).toContain('--strict-mcp-config')
    expect(call.argv).toContain('--no-session-persistence')
    const settings = JSON.parse(call.argv[call.argv.indexOf('--settings') + 1]) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string; onFailure: string }[] }[] }
    }
    const [hook] = settings.hooks.PreToolUse
    expect(hook.matcher).toBe('*')
    expect(hook.hooks[0]).toMatchObject({ onFailure: 'block' })
    expect(hook.hooks[0].command).toContain(`'[]'`)
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, message: 'Nothing to change' })
  })

  it('never sends private titles or full URLs outside work sites', async () => {
    const [board, claude] = await withClaude([NOTHING])
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(
      time(9, 0, 1),
      appFocus(CHROME),
      chromeTab('https://www.example-shop.com/basket/secret-gift?id=7', 'Shop basket')
    )
    await board.at(time(9, 5, 1))
    await runFinished(board, 1, claude)
    await board.at(time(9, 10), appFocus(ONE_PASSWORD), windowTitle(ONE_PASSWORD, null, true))
    await board.at(
      time(9, 20),
      appFocus(CHROME),
      chromeTab('https://github.com/example/app/issues/9', 'Salary review for Alice · Issue #9')
    )
    await board.at(time(9, 25))
    await runFinished(board, 2, claude)
    await board.at(
      time(9, 30),
      chromeTab('https://github.com/example/app/issues/10', 'Flaky test · Issue #10')
    )
    await board.at(time(9, 35))
    await runFinished(board, 3, claude)
    // Added after the time was spent, so only the reasoner's own check can drop the title.
    board.board.actions.setSettings({ ignoreTitlePatterns: ['salary'] })
    await board.at(time(9, 40), slackMessage())
    await board.at(time(9, 42))
    await runFinished(board, 4, claude)

    const prompt = (await claude.prompts()).at(-1) ?? ''
    expect(prompt).toContain('"url":"example-shop.com"')
    expect(prompt).not.toContain('secret-gift')
    expect(prompt).not.toContain('1Password')
    expect(prompt).toContain('https://github.com/example/app/issues/9')
    expect(prompt).not.toContain('Salary')
    expect(prompt).toContain('Flaky test · Issue #10')
  })

  it('asks about a new unlinked stretch over 5 min and links it to the card it names', async () => {
    const link = JSON.stringify({
      changes: [
        { op: 'link', cardId: 'c1', spanIds: ['s2'], reason: 'The design doc is for the Board' }
      ]
    })
    const [board, claude] = await withClaude([link])
    const card = board.board.actions.addCard({ title: 'Board design', column: 'today', lane: null })

    await board.at(time(9, 1), appFocus(CHROME), chromeTab('https://docs.google.com/d/1', 'Board'))
    await board.at(time(9, 5, 59))
    expect(await claude.prompts()).toHaveLength(0)
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)

    expect(board.snapshot().now?.cardId).toBe(card.id)
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, applied: 1 })
  })

  it('takes time off a card when I ask, leaving it on no card', async () => {
    const link = JSON.stringify({
      changes: [{ op: 'link', cardId: 'c1', spanIds: ['s2'], reason: 'The doc is for the Board' }]
    })
    const plan = JSON.stringify({
      changes: [{ op: 'unlink', cardId: 'c1', spanIds: ['s2'], reason: 'A bot, not this work' }]
    })
    const [board, claude] = await withClaude([link, plan])
    const card = board.board.actions.addCard({ title: 'Board design', column: 'today', lane: null })
    await board.at(time(9, 1), appFocus(CHROME), chromeTab('https://docs.google.com/d/1', 'Board'))
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)
    const chrome = (): (string | null)[] =>
      board
        .snapshot()
        .spans.filter((span) => span.context?.app?.name === 'Google Chrome')
        .map((span) => span.cardId)
    expect(chrome()).toEqual([card.id])

    const proposal = await board.board.actions.ask({ cardId: card.id, text: 'that is not this' })
    expect(proposal.steps).toEqual(['Take 1 stretch of time off "Board design"'])
    expect(board.board.actions.applyAsk({ id: proposal.id })).toEqual({ ok: true, applied: 1 })
    expect(chrome()).toEqual([null])
    expect(board.trail('Board design')).toContain('A bot, not this work (you asked)')
  })

  it('focuses the card Claude links my current stretch to, once I have been on it long enough', async () => {
    const link = JSON.stringify({
      changes: [
        { op: 'link', cardId: 'c1', spanIds: ['s2'], reason: 'This file is part of the PR' }
      ]
    })
    const [board, claude] = await withClaude([link])
    await board.at(time(9, 0, 30), githubPr())
    expect(board.card('Hide the popup window').lane).not.toBe('focused')

    await board.at(time(9, 1), appFocus(STUDIO), windowTitle(STUDIO, 'App – Popup.kt'))
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)

    expect(board.card('Hide the popup window').lane).toBe('focused')
  })

  it('gives a short stretch the card Claude links the next stretch in the same window to', async () => {
    const link = JSON.stringify({
      // s1 is Slack before it, s2 the short stretch, s3 Slack again.
      changes: [{ op: 'link', cardId: 'c1', spanIds: ['s4'], reason: 'This file is in the PR' }]
    })
    const [board, claude] = await withClaude([link])
    board.board.actions.setSettings({ windowTitles: true })
    await board.at(time(9, 0, 30), githubPr())
    const popup = [appFocus(STUDIO), windowTitle(STUDIO, 'App – Popup.kt')]
    await board.at(time(9, 1), ...popup)
    await board.at(time(9, 2), appFocus(SLACK_APP))
    await board.at(time(9, 4), ...popup)
    await board.at(time(9, 9))
    await runFinished(board, 1, claude)

    const card = board.card('Hide the popup window')
    const studio = board
      .snapshot()
      .spans.filter((span) => span.context?.app?.name === 'Android Studio')
    expect(studio.map((span) => span.cardId)).toEqual([card.id, card.id])
    const slack = board.snapshot().spans.filter((span) => span.context?.app?.name === 'Slack')
    expect(slack.every((span) => span.cardId === null)).toBe(true)
  })

  it('does not make an ask again for a thread I dismissed', async () => {
    // The second run is for the unlinked time in Slack.
    const [board, claude] = await withClaude([ASK, NOTHING, ASK])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    board.board.actions.dismissAsk(board.card('Look at the red iOS job').id)

    await board.at(
      time(9, 20),
      slackMessage({
        text: 'Any news on iOS job?',
        ts: '1764150000.000200',
        threadTs: '1764150000.000100'
      })
    )
    await board.at(time(9, 22))
    await runFinished(board, 3, claude)

    expect(board.snapshot().cards.map((card) => card.title)).not.toContain(
      'Look at the red iOS job'
    )
  })

  it('marks journal goals for Claude, and a goal Claude merges into its work stays there', async () => {
    const merge = JSON.stringify({
      changes: [{ op: 'merge', fromId: 'c1', intoId: 'c2', reason: 'The goal is the popup work' }]
    })
    const [board, claude] = await withClaude([merge])
    await board.at(time(9, 0, 10), journalGoals(['Popups on iOS']))
    await board.at(time(9, 0, 30), githubPr())
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    const [prompt] = await claude.prompts()
    const data = JSON.parse(prompt.split('```json')[1]?.split('```')[0] ?? '{}') as {
      cards: { title: string; goal?: string }[]
    }
    expect(data.cards.map((card) => [card.title, card.goal ?? null])).toEqual([
      ['Popups on iOS', "in today's note"],
      ['Hide the popup window', null]
    ])

    await board.at(time(9, 10), journalGoals(['[x] Popups on iOS']))
    expect(board.snapshot().cards.map((card) => [card.title, card.column])).toEqual([
      ['Hide the popup window', 'done']
    ])
  })

  it("shows Claude the points under each goal, and which goals are only in an earlier day's note", async () => {
    const [board, claude] = await withClaude([NOTHING])
    await board.at(time(9, 0, 10), journalGoals(['Onboarding | PR reviews'], '2026-11-25'))
    const points = ['Main feature branch review', 'Review the analytics events PR (#512)']
    await board.at(
      time(9, 0, 20),
      journalGoals(['Onboarding'], '2026-11-26', { Onboarding: points })
    )
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    const data = JSON.parse(prompt.split('```json')[1]?.split('```')[0] ?? '{}') as {
      cards: { title: string; goal?: string }[]
      topics: unknown[]
    }
    expect(data.cards.map(({ title, goal }) => ({ title, goal }))).toEqual([
      { title: 'Onboarding | PR reviews', goal: "only in an earlier day's note" }
    ])
    // A goal with points is a topic: its points are its parts.
    expect(data.topics).toEqual([
      {
        id: 't1',
        name: 'Onboarding',
        goal: "in today's note",
        goalPoints: points,
        cards: []
      }
    ])
  })

  it("never asks about time in the Board's own windows", async () => {
    const [board, claude] = await withClaude([NOTHING])
    const daybreak = { bundleId: 'com.rafaelcosta.daybreak', name: 'Daybreak' }
    await board.at(time(9, 1), appFocus(daybreak))
    await board.at(time(9, 20))
    expect(await claude.prompts()).toHaveLength(0)

    await board.at(time(9, 21), slackMessage())
    await board.at(time(9, 23))
    await runFinished(board, 1, claude)
    const [prompt] = await claude.prompts()
    expect(prompt).not.toContain('"app":"Daybreak"')
  })

  it("names a session's card from what I asked in it, and sees no ignored messages", async () => {
    const rename = JSON.stringify({
      changes: [
        {
          op: 'rename',
          cardId: 'c1',
          title: 'Board: know what Claude sessions are about',
          reason: 'The session works on the Board in daybreak'
        }
      ]
    })
    const [board, claude] = await withClaude([rename])
    board.board.actions.setSettings({ ignoreTitlePatterns: ['salary'] })
    const chat = pane({ tabLabel: 'claude chat', agentSessionId: 's1' })
    await board.at(time(9, 1), agentStatus(chat, 'working', 'idle'))
    await board.at(
      time(9, 1, 2),
      claudeSession({
        prompts: ['Make the Board name my sessions', 'Check my salary slip'],
        repos: [sessionRepo(DAYBREAK, 'main', 5)]
      })
    )
    await board.at(time(9, 3, 1))
    expect(await claude.prompts()).toHaveLength(0)
    // 2 min after the session was first read.
    await board.at(time(9, 3, 2))
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    const data = JSON.parse(prompt.slice(prompt.indexOf('```json') + 7, prompt.lastIndexOf('```')))
    expect(data.sessions).toEqual([
      {
        session: linkKey.claudeSession('s1'),
        cards: ['c1'],
        // The agent's own stretch in the timeline.
        spans: ['s2'],
        title: null,
        runsIn: 'acme-app',
        repos: [{ repo: 'daybreak', branch: 'main', edits: 5 }],
        myMessages: ['Make the Board name my sessions']
      }
    ])
    expect(board.card('Board: know what Claude sessions are about').lane).toBe('agents')
  })

  it('sees only the repo of a session in a private session repo', async () => {
    const [board, claude] = await withClaude([NOTHING])
    board.board.actions.setSettings({ privateSessionRepos: [DAYBREAK] })
    const chat = pane({ tabLabel: 'claude chat', agentSessionId: 's1' })
    await board.at(time(9, 1), agentStatus(chat, 'working', 'idle'))
    await board.at(
      time(9, 1, 2),
      claudeSession({
        title: 'Topic merge button',
        prompts: ['Merge saved filters into search revamp'],
        repos: [sessionRepo(DAYBREAK, 'main', 5)]
      })
    )
    await board.at(time(9, 3, 2))
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    const data = JSON.parse(prompt.slice(prompt.indexOf('```json') + 7, prompt.lastIndexOf('```')))
    expect(data.sessions).toEqual([
      { session: linkKey.claudeSession('s1'), cards: ['c1'], spans: ['s2'], private: ['daybreak'] }
    ])
    expect(prompt).toContain('claude-session:s1: private, in daybreak')
    expect(prompt).not.toContain('Merge saved filters')
    expect(prompt).not.toContain('Topic merge button')
  })

  it('splits a card with two PRs: the key moves, whatever order the changes come in', async () => {
    const feature = 'https://github.com/example/acme-app/pull/229'
    const analytics = 'https://github.com/example/app/pull/512'
    const merge = JSON.stringify({
      changes: [{ op: 'merge', fromId: 'c2', intoId: 'c1', reason: 'Same offline work' }]
    })
    const split = JSON.stringify({
      changes: [
        {
          op: 'create',
          ref: 'n1',
          title: 'Review the analytics PR #512',
          column: 'in_progress',
          lane: 'waiting_me',
          links: [`pr:${analytics}`],
          reason: 'The analytics review is its own work'
        },
        { op: 'unlink', cardId: 'c1', keys: [`pr:${analytics}`], reason: 'Not the feature PR' },
        { op: 'rename', cardId: 'c1', title: 'Review the feature PR #229', reason: 'One PR' },
        { op: 'move', cardId: 'c1', column: 'done', reason: 'You reviewed it' }
      ]
    })
    const [board, claude] = await withClaude([merge, split])
    const review = { isMine: false, author: 'dave', reviewAskedOfMe: true }
    await board.at(
      time(9, 1),
      githubPr({ ...review, url: feature, number: 229, title: 'Dark mode' })
    )
    await board.at(
      time(9, 1, 5),
      githubPr({
        ...review,
        url: analytics,
        repo: 'example/app',
        number: 512,
        title: 'Offline events',
        branch: 'offline-events'
      })
    )
    await board.at(time(9, 2), slackMessage())
    await board.at(time(9, 4))
    await runFinished(board, 1, claude)
    expect(board.snapshot().cards).toHaveLength(1)

    await board.at(time(9, 10), slackMessage({ ts: '1764148200.000200', text: 'and again' }))
    await board.at(time(9, 12))
    await runFinished(board, 2, claude)

    expect(board.card('Review the feature PR #229')).toMatchObject({
      column: 'done',
      links: [`pr:${feature}`]
    })
    expect(board.card('Review the analytics PR #512')).toMatchObject({
      lane: 'waiting_me',
      links: [`pr:${analytics}`]
    })
    const prompt = (await claude.prompts())[1]
    expect(prompt).toContain('"unlink"')

    await board.at(time(23, 59, 59) + 999)
    const end = board.snapshot().cards.map((card) => [card.id, card.column, card.links])
    await board.at(time(9, 0, 0, 27))
    const replay = await board.board.pastDay({ date: '2026-11-26', mode: 'replay' })
    expect(replay.skipped).toEqual([])
    expect(replay.record?.cards.map((card) => [card.id, card.column, card.links])).toEqual(
      expect.arrayContaining(end)
    )
  })

  it('answers what I ask with a plan, and applies all of it only when I say so', async () => {
    const feature = 'https://github.com/example/acme-app/pull/229'
    const analytics = 'https://github.com/example/app/pull/512'
    const plan = JSON.stringify({
      message: 'I will split the analytics review off.',
      changes: [
        {
          op: 'create',
          ref: 'n1',
          title: 'Review the analytics PR #512',
          column: 'in_progress',
          lane: 'waiting_me',
          links: [`pr:${analytics}`],
          reason: 'Its own review'
        },
        { op: 'unlink', cardId: 'c1', keys: [`pr:${analytics}`], reason: 'Other PR' },
        { op: 'move', cardId: 'c1', column: 'done', reason: 'Reviewed' }
      ]
    })
    const merge = JSON.stringify({
      changes: [{ op: 'merge', fromId: 'c2', intoId: 'c1', reason: 'One review' }]
    })
    const [board, claude] = await withClaude([merge, plan])
    const review = { isMine: false, author: 'dave', reviewAskedOfMe: true }
    await board.at(
      time(9, 1),
      githubPr({ ...review, url: feature, number: 229, title: 'Offline' }),
      githubPr({ ...review, url: analytics, number: 512, title: 'Events', branch: 'events' })
    )
    // New PRs run the AI at once: that run merges the two reviews.
    await runFinished(board, 1, claude)
    const card = board.card('Review: Offline')
    expect(card.links).toHaveLength(2)

    const proposal = await board.board.actions.ask({ cardId: card.id, text: 'split this' })
    expect(proposal.note).toBe('I will split the analytics review off.')
    expect(proposal.steps).toEqual([
      'Add "Review the analytics PR #512" to Waiting for me, with PR #512',
      'Take PR #512 off "Review: Offline"',
      'Move "Review: Offline" to Done'
    ])
    const prompt = (await claude.prompts())[1]
    expect(prompt).toContain('about card c1')
    expect(prompt).toContain('split this')
    // Nothing changes before I apply it.
    expect(board.snapshot().cards).toHaveLength(1)

    expect(board.board.actions.applyAsk({ id: proposal.id })).toEqual({ ok: true, applied: 3 })
    expect(board.card('Review: Offline')).toMatchObject({
      column: 'done',
      links: [`pr:${feature}`]
    })
    expect(board.card('Review the analytics PR #512').links).toEqual([`pr:${analytics}`])
    expect(board.trail('Review: Offline').at(-1)).toBe('Reviewed (you asked)')
    expect(board.board.actions.applyAsk({ id: proposal.id })).toMatchObject({ ok: false })
  })

  it('shows an ask the message my request links to, however old, and lets it link that', async () => {
    const plan = JSON.stringify({
      changes: [
        {
          op: 'create',
          ref: 'n1',
          title: 'Look at the red iOS job',
          column: 'today',
          isAsk: true,
          links: [linkKey.slack(THREAD)],
          reason: 'You asked for it'
        }
      ]
    })
    const [board, claude] = await withClaude([NOTHING, plan])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    expect(board.snapshot().cards).toHaveLength(0)

    await board.at(time(14, 0))
    const proposal = await board.board.actions.ask({
      cardId: null,
      text: `Can you create a new card for this one? ${THREAD}`
    })

    expect((await claude.prompts()).at(-1)).toContain('why the iOS job is red')
    expect(board.board.actions.applyAsk({ id: proposal.id })).toEqual({ ok: true, applied: 1 })
    expect(board.card('Look at the red iOS job').links).toEqual([linkKey.slack(THREAD)])
  })

  it('applies none of a plan when one of its steps is refused, and says why', async () => {
    const plan = JSON.stringify({
      changes: [
        { op: 'label', cardId: 'c1', label: 'code-review', reason: 'A review' },
        { op: 'done', cardId: 'c9', reason: 'Finished' }
      ]
    })
    const [board] = await withClaude([plan])
    const card = board.board.actions.addCard({ title: 'My name', column: 'today' })
    const proposal = await board.board.actions.ask({ cardId: card.id, text: 'finish it' })
    const result = board.board.actions.applyAsk({ id: proposal.id })
    expect(result).toMatchObject({ ok: false })
    expect(!result.ok && result.failed).toContain(": the board's own checks did not allow it")
    expect(board.card('My name').label).toBeNull()
  })

  it('lets a plan I applied past my own locks, without locking anything, and logs it as asked', async () => {
    const plan = JSON.stringify({
      changes: [
        { op: 'rename', cardId: 'c1', title: 'Another name', reason: 'Clearer' },
        { op: 'merge', fromId: 'c2', intoId: 'c1', reason: 'One review' }
      ]
    })
    const [board] = await withClaude([plan])
    // I named the first, so its title is mine.
    const into = board.board.actions.addCard({ title: 'My name', column: 'today' })
    board.board.actions.linkCard({ cardId: into.id, key: linkKey.ticket('ABC-1') })
    board.board.actions.unlinkCard({ cardId: into.id, key: linkKey.ticket('ABC-1') })
    board.board.actions.addCard({ title: 'Other PR', column: 'today' })
    const proposal = await board.board.actions.ask({ cardId: into.id, text: 'merge them' })

    expect(board.board.actions.applyAsk({ id: proposal.id })).toEqual({ ok: true, applied: 2 })
    expect(board.card('Another name').locks).toMatchObject({ title: true })
    expect(board.snapshot().cards.map((card) => card.title)).not.toContain('Other PR')
    const asked = board.decisions().filter((decision) => decision.actor === 'claude')
    expect(asked.map((decision) => [decision.change.op, decision.asked])).toEqual([
      ['rename', true],
      ['merge', true]
    ])
  })

  it('shows an ask the panes I have open, so it can link the session in one', async () => {
    const plan = JSON.stringify({
      changes: [{ op: 'link', cardId: 'c1', keys: ['claude-session:s9'], reason: 'Checks this PR' }]
    })
    const [board, claude] = await withClaude([plan])
    const checking = pane({ tabLabel: 'analytics', title: 'PR 512', agentSessionId: 's9' })
    // The pane list only comes when it changes: this one is older than the last hour.
    await board.at(time(9, 0), herdrPanes([checking]))
    const card = board.board.actions.addCard({ title: 'Review PR 512', column: 'today' })
    await board.at(time(10, 30))

    const proposal = await board.board.actions.ask({ cardId: card.id, text: 'link its pane' })
    expect((await claude.prompts())[0]).toContain('PR 512\\" [claude-session:s9]')
    expect(board.board.actions.applyAsk({ id: proposal.id })).toEqual({ ok: true, applied: 1 })
    expect(board.card('Review PR 512').links).toContain('claude-session:s9')
  })

  it("shows a pane's herdr tab and pane names, and its session", () => {
    const named = pane({
      tabLabel: 'search',
      paneLabel: 'unit tests',
      title: 'PR 512',
      agentSessionId: 's9'
    })
    const event: BoardEvent = {
      id: 'e1',
      source: 'herdr',
      kind: 'panes',
      ts: time(9),
      payload: { panes: [named] },
      keys: []
    }
    expect(activityLines([event], DEFAULT_BOARD_SETTINGS, new Set())).toEqual([
      '09:00 herdr panes: tab "search" · pane "unit tests" · acme-app@main · "PR 512" [claude-session:s9]'
    ])
  })

  it('drops an answer that is not valid, and changes nothing', async () => {
    const [board, claude] = await withClaude(['Sure! {"changes": [{"op": "explode"}]}'])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    expect(board.snapshot().cards).toEqual([])
    expect(board.snapshot().reasoner).toMatchObject({ ok: false, applied: 0 })
  })

  it('can not rename a card whose title I set', async () => {
    const rename = JSON.stringify({
      changes: [
        { op: 'rename', cardId: 'c1', title: 'A better name', reason: 'Clearer' },
        { op: 'move', cardId: 'c1', column: 'in_progress', lane: 'focused', reason: 'Guess' }
      ]
    })
    const [board, claude] = await withClaude([rename])
    board.board.actions.addCard({ title: 'My name', column: 'today', lane: null })

    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    expect(board.card('My name').column).toBe('today')
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, proposed: 2, applied: 0 })
  })

  it('labels cards it is shown, asks as Discussion, but never a label I set', async () => {
    const answer = JSON.stringify({
      changes: [
        { op: 'label', cardId: 'c1', label: 'planning', reason: 'It is a roadmap' },
        { op: 'label', cardId: 'c2', label: 'admin', reason: 'Guess' },
        ...JSON.parse(ASK).changes
      ]
    })
    const [board, claude] = await withClaude([answer])
    await board.at(time(9, 0, 30), journalGoals(['Q1 roadmap']))
    const mine = board.board.actions.addCard({ title: 'Mine', column: 'today', lane: null })
    board.board.actions.labelCard({ cardId: mine.id, label: 'docs' })

    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    expect(board.card('Q1 roadmap').label).toBe('planning')
    expect(board.card('Mine').label).toBe('docs')
    expect(board.card('Look at the red iOS job').label).toBe('discussion')
    const ask = board.card('Look at the red iOS job')
    expect(board.decisions().map((each) => [each.actor, each.change.op, each.cardId])).toEqual([
      ['you', 'create', mine.id],
      ['you', 'label', mine.id],
      ['claude', 'label', board.card('Q1 roadmap').id],
      ['claude', 'create', ask.id]
    ])
    expect(board.decisions()[3]).toMatchObject({
      links: ask.links,
      reason: expect.any(String),
      change: { op: 'create', title: 'Look at the red iOS job', isAsk: true, label: 'discussion' }
    })
    const [prompt] = await claude.prompts()
    expect(prompt).toContain('"code-review"')
    expect(prompt).toContain('"label": "docs"')
  })

  it('can move a card out of Focused or Agents working, and one into Focused', async () => {
    const move = JSON.stringify({
      changes: [
        { op: 'move', cardId: 'c1', column: 'today', reason: 'Not on it now' },
        { op: 'move', cardId: 'c2', column: 'in_progress', lane: 'waiting_others', reason: 'Sent' }
      ]
    })
    const focus = JSON.stringify({
      changes: [
        { op: 'move', cardId: 'c2', column: 'in_progress', lane: 'focused', reason: 'Back on it' }
      ]
    })
    const [board, claude] = await withClaude([move, focus])
    const agentPane = pane({
      tabId: 't9',
      paneId: 'p9',
      cwd: '/Users/me/code/other',
      repoPath: '/Users/me/code/other',
      branch: 'fix/agent'
    })
    await board.at(time(9, 0, 1), appFocus(GHOSTTY), herdrFocus(pane({ branch: 'fix/x' })))
    await board.at(time(9, 0, 2), agentStatus(agentPane, 'working', 'idle'))
    await board.at(time(9, 3))
    const lanes = (): (string | null)[] => board.snapshot().cards.map((card) => card.lane)
    expect(lanes().sort()).toEqual(['agents', 'focused'])

    await board.at(time(9, 4), slackMessage())
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)

    expect(lanes().sort()).toEqual([null, 'waiting_others'])
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, proposed: 2, applied: 2 })

    await board.at(time(9, 7), slackMessage({ ts: '1764150500.0001' }))
    await board.at(time(9, 9))
    await runFinished(board, 2, claude)

    const focused = board.snapshot().cards.filter((card) => card.lane === 'focused')
    expect(focused).toHaveLength(1)
    expect(board.snapshot().reasoner).toMatchObject({ ok: true, proposed: 1, applied: 1 })
  })

  it(`runs at most ${REASONER_MAX_RUNS_PER_HOUR} times an hour`, async () => {
    const [board, claude] = await withClaude([NOTHING])
    // A new branch: one run for it, then my time has a card and only the messages start runs.
    await board.at(time(9, 0, 1), appFocus(GHOSTTY), herdrFocus(pane({ branch: 'fix/x' })))
    await board.at(time(9, 0, 31))
    await runFinished(board, 1, claude)

    for (let run = 1; run < REASONER_MAX_RUNS_PER_HOUR + 1; run++) {
      // Close enough together that every run falls inside the hour.
      const sent = time(9, 1) + run * 2.5 * MINUTE
      await board.at(sent, slackMessage({ ts: `176415000${run}.0001` }))
      await board.at(sent + 2 * MINUTE)
      if (run < REASONER_MAX_RUNS_PER_HOUR) await runFinished(board, run + 1, claude)
    }
    await board.at(time(9, 58))
    expect(await claude.prompts()).toHaveLength(REASONER_MAX_RUNS_PER_HOUR)

    await board.at(time(10, 3))
    await runFinished(board, REASONER_MAX_RUNS_PER_HOUR + 1, claude)
  }, 30_000)

  it('waits while I am away and while the usage limit is hit', async () => {
    const [board, claude] = await withClaude([NOTHING])

    board.power.emit('lock-screen')
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 10))
    expect(await claude.prompts()).toHaveLength(0)

    board.setAppLimit(time(9, 30))
    board.power.emit('unlock-screen')
    await board.at(time(9, 20))
    expect(await claude.prompts()).toHaveLength(0)

    await board.at(time(9, 30))
    await runFinished(board, 1, claude)
  })

  it('does not run for my own notes to myself, which become cards by code', async () => {
    const [board, claude] = await withClaude([NOTHING])
    await board.at(
      time(9, 1),
      appFocus(GHOSTTY),
      herdrFocus(pane()),
      slackMessage({ isSelfNote: true, authorIsMe: true, text: 'Buy milk' })
    )
    await board.at(time(9, 4))

    expect(await claude.prompts()).toHaveLength(0)
    expect(board.card('Buy milk')).toMatchObject({ isAsk: false, column: 'today' })
  })

  it('sees every new pull request of a poll in one run, drafts marked as drafts', async () => {
    const [board, claude] = await withClaude([NOTHING])
    await board.at(
      time(9, 1),
      githubPr(),
      githubPr({
        url: 'https://github.com/example/acme-app/pull/331',
        number: 331,
        title: 'Render popups without a window',
        draft: true
      })
    )
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    expect(prompt).toContain('Hide the popup window')
    expect(prompt).toMatch(/"title":"Render popups without a window","mine":true,"draft":true/)
    expect(prompt).not.toMatch(/"title":"Hide the popup window","mine":true,"draft"/)
  })
})

/** The prompt's JSON part. */
function dataOf(prompt: string): {
  activity: string[]
  timeline: { id: string; card?: string | null; app?: string }[]
  current?: { keys: string[]; card: string | null; span: string | null }
} {
  return JSON.parse(prompt.slice(prompt.indexOf('```json') + 7, prompt.lastIndexOf('```')))
}

describe('what Claude is shown', () => {
  it('gets what every input sent, one line each, with the noise collapsed', async () => {
    const [board, claude] = await withClaude([NOTHING])
    board.board.actions.setSettings({ windowTitles: true })
    const chat = pane({ tabLabel: 'claude chat', agentSessionId: 's1' })
    const page = chromeTab('https://github.com/example/app/pull/7', 'Fix login · Pull Request #7')
    await board.at(
      time(9, 1),
      { source: 'mac', kind: 'helper-status', payload: { accessibility: true }, keys: [] },
      appFocus(GHOSTTY),
      herdrFocus(chat),
      herdrPanes([chat]),
      gitBranch('fix/login', 'main')
    )
    await board.at(time(9, 1, 10), agentStatus(chat, 'working', 'idle'))
    await board.at(time(9, 1, 20), agentStatus(chat, 'idle', 'working'))
    await board.at(time(9, 1, 30), agentStatus(chat, 'working', 'idle'))
    await board.at(time(9, 1, 40), claudeSession({ title: 'Login fix' }))
    await board.at(time(9, 1, 50), ideProjects([{ name: 'AcmeApp', branch: 'fix/login' }]))
    await board.at(time(9, 2), journalGoals(['Fix the login']))
    await board.at(time(9, 2, 10), appFocus(CHROME), page)
    await board.at(time(9, 2, 20), page)
    await board.at(time(9, 2, 30), appFocus(STUDIO), windowTitle(STUDIO, 'App – Login.kt'))
    await board.at(time(9, 3), slackMessage())
    await board.at(time(9, 5))
    await runFinished(board, 1, claude)

    const { activity } = dataOf((await claude.prompts())[0] ?? '')
    const has = (text: string): string[] => activity.filter((line) => line.includes(text))
    expect(has('mac helper: window titles on')).toHaveLength(1)
    expect(has('herdr: focused tab "claude chat"')).toHaveLength(1)
    expect(has('herdr panes: tab "claude chat"')).toHaveLength(1)
    expect(has('git: acme-app main → fix/login')).toHaveLength(1)
    // Four agent events, one line: its latest state.
    expect(has('herdr agent:')).toEqual([
      '09:01 herdr agent: tab "claude chat" · acme-app@main · claude working [claude-session:s1] (3 changes)'
    ])
    expect(has('claude session claude-session:s1: "Login fix"')).toHaveLength(1)
    expect(has('ide Android Studio: AcmeApp (acme-app@fix/login)')).toHaveLength(1)
    expect(has('journal goals: Fix the login')).toHaveLength(1)
    // The same tab sent twice is one line; the app switch and its window are one line.
    expect(has('chrome: "Fix login · Pull Request #7"')).toHaveLength(1)
    expect(has('mac: Android Studio')).toEqual(['09:02 mac: Android Studio — "App – Login.kt"'])
  })

  it('never shows private apps, ignored titles or ignored messages from any input', async () => {
    const [board, claude] = await withClaude([NOTHING])
    board.board.actions.setSettings({ windowTitles: true, ignoreTitlePatterns: ['salary'] })
    await board.at(time(9, 1), appFocus(ONE_PASSWORD), windowTitle(ONE_PASSWORD, null, true))
    await board.at(time(9, 2), appFocus(STUDIO), windowTitle(STUDIO, 'Salary.kt'))
    await board.at(
      time(9, 3),
      appFocus(CHROME),
      chromeTab('https://www.example-shop.com/salary?id=7', 'My salary slip')
    )
    await board.at(time(9, 4), claudeSession({ prompts: ['Check my salary slip'] }))
    await board.at(time(9, 4, 30), journalGoals(['Ask about my salary']))
    await board.at(time(9, 5), slackMessage())
    await board.at(time(9, 7))
    await runFinished(board, 1, claude)

    const [prompt] = await claude.prompts()
    expect(prompt).not.toContain('1Password')
    // The goal's card keeps its title: it is on my board. What inputs saw is filtered.
    const { activity, timeline, current } = dataOf(prompt ?? '')
    expect(JSON.stringify([activity, timeline, current]).toLowerCase()).not.toContain('salary')
    expect(dataOf(prompt ?? '').activity).toContain('09:03 chrome: example-shop.com')
  })

  it('moves a stretch Claude says is on the wrong card to the right one, and Focused follows', async () => {
    const relink = JSON.stringify({
      changes: [
        {
          op: 'create',
          ref: 'n1',
          title: 'Review the popup PR for Alice',
          column: 'today',
          isAsk: true,
          links: [linkKey.slack(THREAD)],
          reason: 'Alice asked you to review it'
        },
        {
          op: 'link',
          cardId: 'n1',
          spanIds: ['s2'],
          reason: 'This page is the PR Alice asked about'
        }
      ]
    })
    const [board, claude] = await withClaude([relink])
    await board.at(time(9, 0, 30), githubPr())
    await board.at(
      time(9, 1),
      appFocus(CHROME),
      chromeTab(
        'https://github.com/example/acme-app/pull/330',
        'Hide the popup window · Pull Request #330'
      )
    )
    await board.at(time(9, 3))
    expect(board.snapshot().now?.cardId).toBe(board.card('Hide the popup window').id)
    await board.at(time(9, 3, 10), slackMessage())
    await board.at(time(9, 5, 10))
    await runFinished(board, 1, claude)

    const data = dataOf((await claude.prompts())[0] ?? '')
    expect(data.timeline.find((entry) => entry.id === 's2')).toMatchObject({ card: 'c1' })
    expect(data.current).toMatchObject({ span: 's2', card: 'c1' })
    const ask = board.card('Review the popup PR for Alice')
    expect(board.snapshot().now?.cardId).toBe(ask.id)
    await board.at(time(9, 5, 20))
    expect(board.card('Review the popup PR for Alice').lane).toBe('focused')
  })
})

describe('the size of what Claude is shown', () => {
  const settings = DEFAULT_BOARD_SETTINGS

  it(`keeps the newest ${MAX_ACTIVITY} activity lines`, () => {
    const events: BoardEvent[] = Array.from({ length: MAX_ACTIVITY + 50 }, (_, index) => ({
      id: `e${index}`,
      source: 'chrome',
      kind: 'tab',
      ts: time(9) + index * 1000,
      payload: {
        tabId: 1,
        windowId: 1,
        url: `https://github.com/x/y/issues/${index}`,
        title: `Issue ${index}`
      },
      keys: []
    }))
    const lines = activityLines(events, settings, new Set())
    expect(lines).toHaveLength(MAX_ACTIVITY)
    expect(lines.at(-1)).toContain(`Issue ${MAX_ACTIVITY + 49}`)
  })

  it(`keeps the newest ${MAX_TIMELINE} stretches, joining close ones of the same thing and dropping blips`, () => {
    const span = (index: number, app: string, ms: number): Span => ({
      id: `sp${index}`,
      start: time(8) + index * 60_000,
      end: time(8) + index * 60_000 + ms,
      kind: 'me',
      context: {
        app: { bundleId: app, name: app },
        windowTitle: null,
        herdr: null,
        repo: null,
        chrome: null,
        private: false
      },
      label: app,
      cardId: null
    })
    const joined = timelineEntries(
      [span(0, 'a', 50_000), span(1, 'a', 50_000), span(2, 'b', 5_000), span(3, 'c', 50_000)],
      () => null,
      settings
    )
    expect(joined.map((entry) => entry.spanIds)).toEqual([['sp0', 'sp1'], ['sp3']])

    const many = Array.from({ length: MAX_TIMELINE + 30 }, (_, index) =>
      span(index, index % 2 === 0 ? 'a' : 'b', 50_000)
    )
    const entries = timelineEntries(many, () => null, settings)
    expect(entries).toHaveLength(MAX_TIMELINE)
    expect(entries.at(-1)?.spanIds).toEqual([`sp${MAX_TIMELINE + 29}`])
  })
})

describe('a new Claude session for a card', () => {
  const sdkPane = pane({
    workspaceId: 'wC',
    workspaceLabel: 'Acme Web',
    tabId: 'wC:t1',
    tabLabel: 'settings',
    paneId: 'wC:p1'
  })
  const placed = (card: string): string =>
    JSON.stringify({
      changes: [],
      places: [{ card, workspace: 'wC', tab: null, cwd: sdkPane.cwd }]
    })

  async function withPanes(answers: string[]): Promise<{
    board: Harness
    claude: FakeClaude
    opened: { tabName: string; draft?: string; workspaceId: string | null; tabId: string | null }[]
  }> {
    claudeDir = await mkdtemp(join(tmpdir(), 'daybreak-reasoner-'))
    const claude = await fakeClaude(claudeDir, answers)
    const opened: {
      tabName: string
      draft?: string
      workspaceId: string | null
      tabId: string | null
    }[] = []
    h = await harness({
      start: time(9, 0),
      claude: { routesPath: claude.routesPath },
      openClaudePane: (options) => {
        opened.push(options)
        return Promise.resolve({
          workspaceId: options.workspaceId ?? 'wC',
          tabId: 'wC:t9',
          paneId: 'wC:p9',
          sessionId: 'new-session'
        })
      }
    })
    await h.at(time(9, 0), appFocus(SLACK_APP), herdrPanes([sdkPane]))
    return { board: h, claude, opened }
  }

  it('opens where a background run placed the card, with no run of its own, and links to it', async () => {
    const { board, claude, opened } = await withPanes([placed('c1')])
    const card = board.board.actions.addCard({
      title: 'Search analytics',
      column: 'today',
      lane: null
    })
    await board.board.actions.linkCard({ cardId: card.id, key: linkKey.ticket('ABC-12') })
    await board.at(time(9, 1), slackMessage({ text: 'can you look at it?' }))
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    expect((await claude.prompts())[0]).toContain('## Where a new Claude session would go')

    const where = await board.board.actions.openNewClaude({ cardId: card.id })

    expect(where).toEqual({ workspace: 'Acme Web', tab: 'Search analytics' })
    expect(await claude.prompts()).toHaveLength(1)
    expect(opened[0]).toMatchObject({ workspaceId: 'wC', tabId: null, cwd: sdkPane.cwd })
    expect(opened[0].draft).toContain('"Search analytics"')
    expect(opened[0].draft).toContain('Jira ABC-12')
    expect(board.card('Search analytics').links).toEqual(
      expect.arrayContaining([linkKey.herdrPane('wC:p9'), linkKey.claudeSession('new-session')])
    )
  })

  it('places a card with no spot yet when I click, and refuses a spot that is not open', async () => {
    const { board, claude, opened } = await withPanes([
      JSON.stringify({ changes: [], places: [{ card: 'c1', workspace: 'gone', cwd: '/x' }] }),
      placed('c1')
    ])
    const card = board.board.actions.addCard({ title: 'Postmortem', column: 'today', lane: null })

    await expect(board.board.actions.openNewClaude({ cardId: card.id })).rejects.toThrow(
      'could not pick a place'
    )
    await board.board.actions.openNewClaude({ cardId: card.id })

    const prompts = await claude.prompts()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('c1 "Postmortem"')
    expect(prompts[1]).toContain('workspace wC "Acme Web"')
    expect(opened).toHaveLength(1)
  })
})
