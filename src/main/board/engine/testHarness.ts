import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { slackKeys } from '../collectors/slack'
import { agendaKeys } from '../agenda'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  boardDay,
  linkKey,
  type BoardEventInput,
  type BoardSnapshot,
  type CalendarAgenda,
  type CalendarEvent,
  type Card,
  type ClaudeSession,
  type ClaudeSessionRepo,
  type CollectorStatus,
  type Decision,
  type GithubPr,
  type HerdrPaneInfo,
  type IdeProject,
  type SlackMessage
} from '@shared/board'
import {
  BoardStore,
  createBoard,
  type Board,
  type BoardDeps,
  type Collector,
  type CollectorContext,
  type InspectorHost
} from '..'
import { createPollHost } from '../collectors/poller'
import { FakeClock, FakeIpc, FakePower } from '../testSupport'
import { boardEngine, type EngineOptions } from '.'

export const MINUTE = 60_000
export const REPO = '/Users/me/code/acme-app'
export const GHOSTTY = { bundleId: 'com.mitchellh.ghostty', name: 'Ghostty' }
export const HERDR_APP = { bundleId: 'dev.herdr.app', name: 'Herdr' }
export const CHROME = { bundleId: 'com.google.Chrome', name: 'Google Chrome' }
export const SLACK_APP = { bundleId: 'com.tinyspeck.slackmacgap', name: 'Slack' }
export const STUDIO = { bundleId: 'com.google.android.studio', name: 'Android Studio' }
export const TEAMS = { bundleId: 'com.microsoft.teams2', name: 'Microsoft Teams' }
export const ONE_PASSWORD = { bundleId: 'com.1password.1password', name: '1Password' }

const FAKE_CLAUDE = resolve('test/fake-claude/claude')
const quiet = { info: () => {}, warn: () => {}, error: () => {} }

/** 26 Nov 2026 at this local time. */
export function time(hour: number, minute = 0, second = 0, day = 26): number {
  return new Date(2026, 10, day, hour, minute, second).getTime()
}

/** An input the test drives by hand. */
class HandCollector implements Collector {
  readonly id = 'hand'
  readonly label = 'Hand'
  readonly mode = 'push' as const
  ctx?: CollectorContext
  start(ctx: CollectorContext): void {
    this.ctx = ctx
  }
  stop(): void {
    this.ctx = undefined
  }
  status(): CollectorStatus {
    return {
      id: this.id,
      label: this.label,
      mode: this.mode,
      state: 'live',
      lastEventAt: null,
      lastPollAt: null,
      message: null
    }
  }
}

export interface Harness {
  clock: FakeClock
  power: FakePower
  board: Board
  dir: string
  /** Moves the clock to `time` (firing timers), then emits the events stamped with it. */
  at(time: number, ...events: BoardEventInput[]): Promise<void>
  snapshot(day?: number): BoardSnapshot
  card(title: string): Card
  trail(title: string): string[]
  /** Every decision I and Claude made so far, from the Board's own database. */
  decisions(): Decision[]
  /** The routine queue hit the usage limit until then (null: not hit). */
  setAppLimit(until: number | null): void
  /** Stops the board and starts a new one on the same folder at `time`. */
  restart(time: number): Promise<void>
  close(): Promise<void>
}

export interface HarnessOptions {
  start: number
  /** Wires the reasoner to the fake claude with these routes. */
  claude?: { routesPath: string }
  /** The Board events window, as the host would give it. */
  inspector?: InspectorHost
  openHerdrTab?: (tab: { workspaceId: string; tabId: string }) => Promise<void>
  openClaudePane?: BoardDeps['openClaudePane']
  sessionKept?: BoardDeps['sessionKept']
  herdrBackend?: EngineOptions['herdrBackend']
}

export async function harness(options: HarnessOptions): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'daybreak-engine-'))
  const clock = new FakeClock(options.start)
  const power = new FakePower()
  let hand = new HandCollector()
  const polls = createPollHost(clock)
  let appLimitUntil: number | null = null
  if (options.claude) {
    const routesPath = options.claude.routesPath
    polls.connect({
      environment: () =>
        Promise.resolve({
          binary: FAKE_CLAUDE,
          env: { ...process.env, FAKE_CLAUDE_ROUTES: routesPath }
        }),
      guard: { nodePath: process.execPath, scriptPath: resolve('resources/claude-guard.mjs') },
      usageLimitUntil: () => appLimitUntil
    })
  }
  const engineOptions: EngineOptions = {
    ...(options.claude ? { reasoner: { polls } } : {}),
    herdrBackend: options.herdrBackend
  }
  const make = (): Board =>
    createBoard({
      ipc: new FakeIpc(),
      push: () => {},
      dataDir: join(dir, 'board'),
      power,
      collectors: [hand],
      engine: boardEngine(engineOptions),
      inspector: options.inspector,
      openHerdrTab: options.openHerdrTab,
      openClaudePane: options.openClaudePane,
      sessionKept: options.sessionKept,
      polls,
      clock,
      log: quiet
    })
  // The tests' ticket keys use these prefixes; a fresh Board has none.
  const seed = BoardStore.open(join(dir, 'board'), () => clock.now())
  try {
    seed.updateSettings({ ticketPrefixes: ['ABC', 'XYZ'] })
  } finally {
    seed.close()
  }
  let board = make()
  await board.start()

  const self: Harness = {
    clock,
    power,
    dir,
    get board() {
      return board
    },
    async at(time, ...events) {
      if (time > clock.now()) clock.advance(time - clock.now())
      for (const event of events) hand.ctx?.emit(event)
      await settle()
    },
    snapshot: (day) => board.snapshot(boardDay(day ?? clock.now())),
    card(title) {
      const found = self.snapshot().cards.find((card) => card.title === title)
      if (!found) {
        const titles = self.snapshot().cards.map((card) => card.title)
        throw new Error(`No card "${title}" in ${JSON.stringify(titles)}`)
      }
      return found
    },
    trail(title) {
      const id = self.card(title).id
      return self
        .snapshot()
        .trail.filter((entry) => entry.cardId === id)
        .map((entry) => entry.text)
    },
    decisions() {
      const reader = BoardStore.open(join(dir, 'board'), () => clock.now())
      try {
        return reader.decisionsBetween(0, Number.MAX_SAFE_INTEGER)
      } finally {
        reader.close()
      }
    },
    setAppLimit(until) {
      appLimitUntil = until
    },
    async restart(time) {
      await board.stop()
      clock.time = time
      hand = new HandCollector()
      board = make()
      await board.start()
      await settle()
    },
    async close() {
      await board.stop()
      await rm(dir, { recursive: true, force: true })
    }
  }
  return self
}

/** Lets the engine's batch and any child process output run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
}

// ---------- Events, as the inputs send them ----------

export function appFocus(app: { bundleId: string; name: string }): BoardEventInput {
  return { source: 'mac', kind: 'app-focus', payload: { ...app, pid: 1 }, keys: [] }
}

export function ideProjects(
  projects: Partial<IdeProject>[],
  app: { bundleId: string; name: string } = STUDIO
): BoardEventInput {
  return {
    source: 'ide',
    kind: 'projects',
    payload: {
      bundleId: app.bundleId,
      app: app.name,
      projects: projects.map((project) => ({
        name: 'AcmeApp',
        path: REPO,
        repoPath: REPO,
        branch: 'main',
        frameTitle: null,
        activatedAt: null,
        ...project
      }))
    },
    keys: []
  }
}

export function windowTitle(
  app: { bundleId: string; name: string },
  title: string | null,
  isPrivate = false
): BoardEventInput {
  return {
    source: 'mac',
    kind: 'window',
    payload: { ...app, title, private: isPrivate },
    keys: []
  }
}

export function pane(overrides: Partial<HerdrPaneInfo> = {}): HerdrPaneInfo {
  return {
    workspaceId: 'w1',
    workspaceLabel: 'app',
    tabId: 't1',
    tabLabel: null,
    paneId: 'p1',
    paneLabel: null,
    cwd: REPO,
    repoPath: REPO,
    branch: 'main',
    agent: null,
    agentStatus: null,
    title: null,
    agentSessionId: null,
    ...overrides
  }
}

export function herdrFocus(info: HerdrPaneInfo): BoardEventInput {
  return { source: 'herdr', kind: 'focus', payload: info, keys: [] }
}

/** Another repo, e.g. one a Claude session in the acme-app checkout edits. */
export const DAYBREAK = '/Users/me/code/daybreak'

/** A Claude session's summary, as the Claude sessions input sends it. */
export function claudeSession(overrides: Partial<ClaudeSession> = {}): BoardEventInput {
  const session: ClaudeSession = {
    sessionId: 's1',
    title: null,
    prompts: ['Make the Board know what my Claude sessions are about'],
    cwd: REPO,
    repos: [],
    links: [],
    entrypoint: null,
    updatedAt: time(9, 0),
    ...overrides
  }
  const keys = [
    linkKey.claudeSession(session.sessionId),
    ...session.repos
      .filter((repo) => repo.edits > 0 && repo.branch)
      .map((repo) => linkKey.branch(repo.repoPath, repo.branch as string)),
    ...session.links
  ]
  return { source: 'claude', kind: 'session', payload: session, keys }
}

/** A repo a session works in. */
export function sessionRepo(
  repoPath: string,
  branch: string,
  edits: number,
  touches = 0
): ClaudeSessionRepo {
  return { repoPath, branch, edits, touches, lastAt: time(9, 0) }
}

export function herdrPaneClosed(info: HerdrPaneInfo): BoardEventInput {
  return {
    source: 'herdr',
    kind: 'pane-closed',
    payload: { workspaceId: info.workspaceId, tabId: info.tabId, paneId: info.paneId },
    keys: [linkKey.herdrPane(info.paneId)]
  }
}

export function herdrPanes(panes: HerdrPaneInfo[]): BoardEventInput {
  return { source: 'herdr', kind: 'panes', payload: { panes }, keys: [] }
}

export function agentStatus(
  info: HerdrPaneInfo,
  status: NonNullable<HerdrPaneInfo['agentStatus']>,
  previous: HerdrPaneInfo['agentStatus'] = null
): BoardEventInput {
  return {
    source: 'herdr',
    kind: 'agent-status',
    payload: { ...info, agent: 'claude', agentStatus: status, previous },
    keys: []
  }
}

export function gitBranch(branch: string, previous: string | null = null): BoardEventInput {
  return {
    source: 'git',
    kind: 'branch',
    payload: { repoPath: REPO, repoName: 'acme-app', branch, previous },
    keys: []
  }
}

export function gitBranchOf(repoPath: string, branch: string): BoardEventInput {
  const repoName = repoPath.split('/').pop() ?? repoPath
  return {
    source: 'git',
    kind: 'branch',
    payload: { repoPath, repoName, branch, previous: null },
    keys: []
  }
}

export function chromeTab(url: string, title: string): BoardEventInput {
  return { source: 'chrome', kind: 'tab', payload: { tabId: 1, windowId: 1, url, title }, keys: [] }
}

export function githubPr(overrides: Partial<GithubPr> = {}): BoardEventInput {
  const pr: GithubPr = {
    url: 'https://github.com/example/acme-app/pull/330',
    repo: 'example/acme-app',
    number: 330,
    title: 'Hide the popup window',
    author: 'me',
    branch: 'fix/hide-popup-window',
    isMine: true,
    state: 'open',
    draft: false,
    reviewAskedOfMe: false,
    reviewState: 'pending',
    ci: 'passing',
    reviewers: ['alice'],
    updatedAt: '2026-11-26T10:00:00Z',
    ...overrides
  }
  return { source: 'github', kind: 'pr', payload: pr, keys: [`pr:${pr.url}`] }
}

export function slackMessage(overrides: Partial<SlackMessage> = {}): BoardEventInput {
  const message: SlackMessage = {
    channelId: 'C1',
    channelName: 'team-app',
    author: 'Alice',
    authorIsMe: false,
    isDm: false,
    isSelfNote: false,
    mentionsMe: true,
    text: 'could you take a look at why the iOS job is red?',
    ts: '1764150000.000100',
    threadTs: null,
    permalink: 'https://example.slack.com/archives/C1/p1764150000000100',
    ...overrides
  }
  return {
    source: 'slack',
    kind: 'message',
    payload: message,
    keys: slackKeys(message)
  }
}

export function jiraIssue(
  key: string,
  statusCategory: 'todo' | 'in_progress' | 'done',
  status = 'Done'
): BoardEventInput {
  return {
    source: 'jira',
    kind: 'issue',
    payload: {
      key,
      summary: 'Sync timeout',
      status,
      statusCategory,
      url: `https://example.atlassian.net/browse/${key}`,
      updatedAt: '2026-11-26T10:00:00Z'
    },
    keys: [`ticket:${key}`]
  }
}

export function journalGoals(
  goals: string[],
  date = '2026-11-26',
  points: Record<string, string[]> = {}
): BoardEventInput {
  return {
    source: 'journal',
    kind: 'goals',
    payload: { date, filePath: `/notes/${date}.md`, goals, points },
    keys: []
  }
}

/** A meeting I accepted, with Teams, on 26 Nov. */
export function calendarEvent(
  title: string,
  start: number,
  end: number,
  overrides: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id: `${title}@${start}`,
    title,
    start,
    end,
    allDay: false,
    availability: 'busy',
    cancelled: false,
    myResponse: 'accepted',
    organizer: 'Alice',
    organizedByMe: false,
    attendees: 6,
    meetingLink: 'teams',
    private: false,
    ...overrides
  }
}

/** Today's calendar, as the calendar input sends it. */
export function calendarAgenda(events: CalendarEvent[]): BoardEventInput {
  const agenda: CalendarAgenda = { day: '2026-11-26', from: 'eventkit', calendars: 2, events }
  return { source: 'calendar', kind: 'agenda', payload: agenda, keys: agendaKeys(agenda) }
}

// ---------- The fake claude ----------

export interface FakeClaude {
  routesPath: string
  /** Every prompt the fake was called with. */
  prompts(): Promise<string[]>
}

/** Routes every reasoner call to the given answers in turn (the last repeats). */
export async function fakeClaude(dir: string, answers: string[]): Promise<FakeClaude> {
  const fixtures = await Promise.all(
    answers.map(async (answer, index) => {
      const path = join(dir, `answer-${index}.ndjson`)
      const lines = [
        { type: 'system', subtype: 'init', session_id: '__SESSION_ID__', model: 'sonnet' },
        {
          type: 'result',
          subtype: 'success',
          session_id: '__SESSION_ID__',
          is_error: false,
          duration_ms: 40_000,
          total_cost_usd: 0.05,
          usage: {
            input_tokens: 9000,
            output_tokens: 600,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0
          },
          result: answer
        }
      ]
      await writeFile(path, lines.map((line) => JSON.stringify(line)).join('\n'))
      return path
    })
  )
  const routesPath = join(dir, 'routes.json')
  const logPath = join(dir, 'calls.ndjson')
  await writeFile(
    routesPath,
    JSON.stringify({ routes: [{ match: 'work board', fixtures }], log: logPath })
  )
  return {
    routesPath,
    async prompts() {
      const text = await readFile(logPath, 'utf8').catch(() => '')
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    }
  }
}
