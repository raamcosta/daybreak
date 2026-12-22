import {
  boardDay,
  linkKey,
  type BoardEvent,
  type GithubPr,
  type HerdrAgentStatus,
  type CollectorMode,
  type CollectorState,
  type CollectorStatus,
  type Column,
  type Context,
  type Lane,
  type ReasonerRun,
  type SpanKind
} from '@shared/board'
import { dayRecordOf } from '../history/dayRecord'
import { REASONER_RUN_KEY } from '../snapshot'
import { BoardStore, type ChangeBy } from '../store'
import { systemClock, type Clock, type Collector } from '../types'
import type { BoardHost } from '..'

/** The demo's "now": the board always looks like mid-afternoon, whatever the real time. */
const DEMO_HOUR = 15
const DEMO_MINUTE = 40

const REPO = '/Users/demo/code/acme-app'
const SDK_REPO = '/Users/demo/code/acme-sdk'
const GITHUB = 'https://github.com/example/acme-app/pull'
const SLACK = 'https://example.slack.com/archives/C0DEMO'

/**
 * The browser-mode demo Board: seeded data in `dataDir` (a temp folder, never
 * the real one), a clock that reads 15:40 today, inputs that only report a
 * status, and no power events.
 */
export function demoBoardHost(dataDir: string, now: Date): BoardHost {
  const clock = demoClock(now)
  seedDemoBoard(dataDir, clock.now())
  return { dataDir, power: null, collectors: demoCollectors(clock), clock }
}

/** The system clock, moved so that it reads 15:40 on the day of `now` from this moment on. */
export function demoClock(now: Date): Clock {
  const target = new Date(now)
  target.setHours(DEMO_HOUR, DEMO_MINUTE, 0, 0)
  const offset = target.getTime() - Date.now()
  return { ...systemClock, now: () => Date.now() + offset }
}

interface CardSeed {
  title: string
  column: Column
  lane?: Lane
  links: string[]
  isAsk?: boolean
  /** Hours and minutes today; a negative hour means yesterday. */
  created: [number, number]
  createdBy: ChangeBy
  moves?: { at: [number, number]; column: Column; lane?: Lane; by: ChangeBy }[]
  rename?: { at: [number, number]; title: string }
}

interface SpanSeed {
  from: [number, number]
  to: [number, number] | null
  kind: SpanKind
  card?: number
  context?: Partial<Context>
}

const ghostty = { bundleId: 'com.mitchellh.ghostty', name: 'Ghostty' }
const chrome = { bundleId: 'com.google.Chrome', name: 'Google Chrome' }
const slack = { bundleId: 'com.tinyspeck.slackmacgap', name: 'Slack' }
const studio = { bundleId: 'com.google.android.studio', name: 'Android Studio' }

const syncBranch = linkKey.branch(REPO, 'fix/ABC-101-sync-timeout')
const popupBranch = linkKey.branch(REPO, 'fix/hide-popup-render-window')

const CARDS: CardSeed[] = [
  {
    title: 'Sync timeout on iOS',
    column: 'in_progress',
    lane: 'focused',
    links: [linkKey.ticket('ABC-101'), syncBranch, linkKey.herdrPane('w1:t2:p1')],
    created: [9, 5],
    createdBy: { actor: 'rules', reason: 'You switched to the branch fix/ABC-101-sync-timeout' },
    moves: [
      {
        at: [9, 7],
        column: 'in_progress',
        lane: 'focused',
        by: { actor: 'rules', reason: 'You worked on it for 90 s' }
      },
      {
        at: [11, 2],
        column: 'in_progress',
        lane: 'waiting_me',
        by: { actor: 'rules', reason: 'Paused 11:02: you switched to another task' }
      },
      {
        at: [15, 12],
        column: 'in_progress',
        lane: 'focused',
        by: { actor: 'rules', reason: 'You came back to it for 90 s' }
      }
    ]
  },
  {
    title: 'Hide the popup render window',
    column: 'in_progress',
    lane: 'agents',
    links: [popupBranch, linkKey.herdrPane('w1:t3:p1')],
    created: [10, 40],
    createdBy: { actor: 'rules', reason: 'An agent started on fix/hide-popup-render-window' },
    moves: [
      {
        at: [14, 55],
        column: 'in_progress',
        lane: 'agents',
        by: { actor: 'event', reason: 'The agent in herdr tab "popup" is working' }
      }
    ]
  },
  {
    title: 'Review the export SDK PR',
    column: 'in_progress',
    lane: 'waiting_me',
    links: [linkKey.pr(`${GITHUB}/234`), linkKey.branch(SDK_REPO, 'export/sdk')],
    created: [13, 20],
    createdBy: { actor: 'event', reason: 'A review was asked of you on #234' }
  },
  {
    title: 'SDK translations',
    column: 'in_progress',
    lane: 'waiting_others',
    links: [linkKey.pr(`${GITHUB}/322`)],
    created: [-1, 16],
    createdBy: { actor: 'rules', reason: 'You opened PR #322' },
    moves: [
      {
        at: [9, 30],
        column: 'in_progress',
        lane: 'waiting_others',
        by: { actor: 'rules', reason: 'Your PR waits for review, with nothing for you to do' }
      }
    ]
  },
  {
    title: 'Keep the release pipeline healthy',
    column: 'in_progress',
    lane: 'ongoing',
    links: [],
    created: [-1, 10],
    createdBy: { actor: 'you', reason: 'You added it' }
  },
  {
    title: 'Try the new sync engine',
    column: 'in_progress',
    lane: 'parked',
    links: [],
    created: [-1, 11],
    createdBy: { actor: 'you', reason: 'You added it' }
  },
  {
    title: 'Answer Alice about the release date',
    column: 'today',
    links: [linkKey.slack(`${SLACK}/p1732630000`)],
    isAsk: true,
    created: [14, 48],
    createdBy: { actor: 'claude', reason: 'Alice asked you in #releases when 3.12 ships' }
  },
  {
    title: 'Plan the sprint demo',
    column: 'today',
    links: [],
    created: [8, 50],
    createdBy: { actor: 'event', reason: "A goal in today's journal note" }
  },
  {
    title: 'Board design doc',
    column: 'today',
    links: [],
    created: [-1, 17],
    createdBy: { actor: 'you', reason: 'You added it' }
  },
  {
    title: 'ABC-321',
    column: 'done',
    links: [linkKey.ticket('ABC-321'), linkKey.pr(`${GITHUB}/253`)],
    created: [9, 0],
    createdBy: { actor: 'rules', reason: 'You opened PR #253 for ABC-321' },
    moves: [
      {
        at: [11, 20],
        column: 'done',
        by: { actor: 'event', reason: 'PR #253 was merged', fact: true }
      }
    ],
    rename: { at: [9, 15], title: 'Crash: configurations must be unique' }
  }
]

const SPANS: SpanSeed[] = [
  { from: [9, 0], to: [9, 5], kind: 'me', card: 7, context: { app: ghostty } },
  { from: [9, 5], to: [10, 40], kind: 'me', card: 0, context: { app: studio } },
  { from: [10, 40], to: [11, 2], kind: 'me', card: 1, context: { app: ghostty } },
  { from: [11, 2], to: [11, 20], kind: 'me', card: 7, context: { app: chrome } },
  { from: [11, 20], to: [11, 24], kind: 'private', context: {} },
  { from: [11, 24], to: [12, 30], kind: 'me', card: 0, context: { app: studio } },
  { from: [12, 30], to: [13, 15], kind: 'away' },
  { from: [13, 15], to: [13, 20], kind: 'me', context: { app: slack } },
  { from: [13, 20], to: [14, 10], kind: 'me', card: 2, context: { app: chrome } },
  { from: [14, 10], to: [14, 25], kind: 'paused' },
  { from: [14, 25], to: [14, 50], kind: 'me', card: 5, context: { app: chrome } },
  { from: [14, 50], to: [15, 10], kind: 'me', context: { app: slack } },
  { from: [15, 10], to: null, kind: 'me', card: 0, context: { app: ghostty } },
  { from: [10, 42], to: [11, 30], kind: 'agent', card: 1 },
  { from: [13, 40], to: [14, 20], kind: 'agent', card: 0 },
  { from: [14, 55], to: null, kind: 'agent', card: 1 }
]

/**
 * Writes the demo board: cards in every lane, a day of spans and the
 * reasoner's last run. Does nothing when the folder already has cards.
 */
export function seedDemoBoard(dataDir: string, now: number): void {
  let time = now
  const store = BoardStore.open(dataDir, () => time)
  try {
    if (store.openCards().length > 0) return
    const base = new Date(now)
    const at = ([hour, minute]: [number, number]): number => {
      const day = new Date(base)
      if (hour < 0) {
        day.setDate(day.getDate() - 1)
        day.setHours(minute, 0, 0, 0)
      } else {
        day.setHours(hour, minute, 0, 0)
      }
      return day.getTime()
    }
    const ids = store.transaction(() =>
      CARDS.map((seed) => {
        time = at(seed.created)
        const first = seed.moves?.[0]
        const card = store.createCard(
          {
            title: seed.title,
            column: first ? 'today' : seed.column,
            lane: first ? null : (seed.lane ?? null),
            links: seed.links,
            isAsk: seed.isAsk
          },
          seed.createdBy
        )
        if (seed.rename) {
          time = at(seed.rename.at)
          store.renameCard(card.id, seed.rename.title, {
            actor: 'claude',
            reason: 'Named after the ticket'
          })
        }
        for (const move of seed.moves ?? []) {
          time = at(move.at)
          store.moveCard(card.id, move.column, move.lane ?? null, move.by)
        }
        return card.id
      })
    )
    store.transaction(() => {
      for (const span of SPANS) {
        const context = span.context ? contextOf(span) : null
        store.insertSpan({
          start: at(span.from),
          end: span.to ? at(span.to) : null,
          kind: span.kind,
          context,
          label: labelOf(span, context),
          cardId: span.card === undefined ? null : ids[span.card]
        })
      }
    })
    store.transaction(() => {
      time = at([9, 20])
      const claude = { actor: 'claude' as const, reason: 'Both are about the sync' }
      const sync = store.createTopic({ name: 'Sync' }, claude)
      for (const index of [0, 5]) store.setCardTopic(ids[index], sync.id, claude)
    })
    time = now
    store.appendEvents([
      {
        id: 'demo-focus-1',
        source: 'mac',
        kind: 'app-focus',
        ts: at([15, 10]),
        payload: { bundleId: ghostty.bundleId, name: ghostty.name },
        keys: []
      },
      {
        id: 'demo-agent-1',
        source: 'herdr',
        kind: 'agent-status',
        ts: at([14, 55]),
        payload: herdrPane('w1:t3:p1', 'popup', 'fix/hide-popup-render-window', 'working'),
        keys: [linkKey.herdrPane('w1:t3:p1'), popupBranch]
      },
      {
        id: 'demo-herdr-focus-1',
        source: 'herdr',
        kind: 'focus',
        ts: at([15, 10]),
        payload: herdrPane('w1:t2:p1', 'sync timeout', 'fix/ABC-101-sync-timeout', 'idle'),
        keys: [linkKey.herdrPane('w1:t2:p1'), syncBranch, linkKey.ticket('ABC-101')]
      },
      {
        id: 'demo-jira-1',
        source: 'jira',
        kind: 'issue',
        ts: at([9, 3]),
        payload: {
          key: 'ABC-101',
          summary: 'Sync times out on iOS after sleep',
          status: 'In Progress',
          statusCategory: 'in_progress',
          url: 'https://example.atlassian.net/browse/ABC-101',
          updatedAt: new Date(at([9, 3])).toISOString()
        },
        keys: [linkKey.ticket('ABC-101')]
      },
      githubPr(234, at([13, 18]), {
        title: 'Export SDK',
        author: 'alice',
        branch: 'export/sdk',
        isMine: false,
        reviewAskedOfMe: true,
        ci: 'passing'
      }),
      githubPr(322, at([9, 30]), {
        title: 'SDK translations',
        author: 'demo',
        branch: 'translations/unified-acme-sdk-strings',
        reviewState: 'pending',
        reviewers: ['alice', 'bob']
      }),
      githubPr(253, at([11, 20]), {
        title: 'Fix crash: configurations must be unique',
        author: 'demo',
        branch: 'fix/ABC-321-crash',
        state: 'merged',
        ci: 'passing',
        reviewState: 'approved'
      }),
      {
        id: 'demo-slack-1',
        source: 'slack',
        kind: 'message',
        ts: at([14, 47]),
        payload: {
          channelId: 'C0DEMO',
          channelName: 'releases',
          author: 'Alice',
          authorIsMe: false,
          isDm: false,
          isSelfNote: false,
          mentionsMe: true,
          text: 'Do you know when 3.12 ships? The team is asking.',
          ts: '1732630000.000100',
          threadTs: null,
          permalink: `${SLACK}/p1732630000`
        },
        keys: [linkKey.slack(`${SLACK}/p1732630000`)]
      }
    ])
    const run: ReasonerRun = {
      at: at([15, 32]),
      ok: true,
      proposed: 3,
      applied: 2,
      message: 'Made one new ask and linked 25 min of Slack to it'
    }
    store.setMeta(REASONER_RUN_KEY, run)
    // So "As it was" has a day to show: today's board, saved as yesterday's.
    const DAY_MS = 24 * 3600_000
    const back = (ms: number): number => ms - DAY_MS
    const record = dayRecordOf(store, boardDay(now), now)
    store.saveDayRecord({
      ...record,
      date: boardDay(back(now)),
      at: back(record.at),
      cards: record.cards.map((card) => ({
        ...card,
        createdAt: back(card.createdAt),
        doneAt: card.doneAt === null ? null : back(card.doneAt)
      })),
      trail: record.trail.map((entry) => ({ ...entry, ts: back(entry.ts) })),
      spans: record.spans.map((span) => ({
        ...span,
        start: back(span.start),
        end: span.end === null ? null : back(span.end)
      }))
    })
  } finally {
    store.close()
  }
}

function herdrPane(
  paneId: string,
  tab: string,
  branch: string,
  agentStatus: 'idle' | 'working'
): HerdrAgentStatus {
  const [workspaceId, tabId] = paneId.split(':')
  return {
    workspaceId,
    workspaceLabel: 'app',
    tabId,
    tabLabel: tab,
    paneId,
    paneLabel: null,
    cwd: REPO,
    repoPath: REPO,
    branch,
    agent: 'claude',
    agentStatus,
    title: null,
    agentSessionId: null,
    previous: null
  }
}

function githubPr(number: number, ts: number, pr: Partial<GithubPr>): BoardEvent {
  const url = `${GITHUB}/${number}`
  const payload: GithubPr = {
    url,
    repo: 'example/acme-app',
    number,
    title: '',
    author: 'demo',
    branch: '',
    isMine: true,
    state: 'open',
    draft: false,
    reviewAskedOfMe: false,
    reviewState: 'none',
    ci: 'none',
    reviewers: [],
    updatedAt: new Date(ts).toISOString(),
    ...pr
  }
  return {
    id: `demo-pr-${number}`,
    source: 'github',
    kind: 'pr',
    ts,
    payload,
    keys: [linkKey.pr(url)]
  }
}

function contextOf(span: SpanSeed): Context {
  const herdr =
    span.context?.app === ghostty ? { workspace: 'app', tab: 'search', pane: 'w1:t2:p1' } : null
  return {
    app: span.context?.app ?? null,
    windowTitle: null,
    herdr,
    repo:
      span.context?.app === studio || herdr
        ? { path: REPO, branch: 'fix/ABC-101-sync-timeout' }
        : null,
    chrome:
      span.context?.app === chrome
        ? { url: `${GITHUB}/234`, title: 'Export SDK · Pull request' }
        : null,
    private: span.kind === 'private'
  }
}

function labelOf(span: SpanSeed, context: Context | null): string {
  if (span.kind === 'away') return 'Away'
  if (span.kind === 'paused') return 'Paused'
  if (span.kind === 'private') return 'Private'
  if (span.kind === 'agent') return 'Claude, on its own'
  const app = context?.app?.name ?? 'Other'
  return context?.repo ? `${app} · acme-app @ ${context.repo.branch}` : app
}

interface DemoInput {
  id: string
  label: string
  mode: CollectorMode
  state: CollectorState
  /** Minutes before now; null: never. */
  lastEventAgo: number | null
  lastPollAgo?: number
  message?: string
}

const DEMO_INPUTS: DemoInput[] = [
  { id: 'mac', label: 'App focus', mode: 'push', state: 'live', lastEventAgo: 1 },
  {
    id: 'window-titles',
    label: 'Window titles',
    mode: 'push',
    state: 'needs-setup',
    lastEventAgo: null,
    message: 'Turn on window titles in Board settings (needs Accessibility)'
  },
  { id: 'power', label: 'Away / back', mode: 'push', state: 'live', lastEventAgo: 145 },
  { id: 'git', label: 'Git branches', mode: 'push', state: 'live', lastEventAgo: 30 },
  { id: 'herdr', label: 'herdr', mode: 'push', state: 'live', lastEventAgo: 2 },
  {
    id: 'chrome',
    label: 'Chrome',
    mode: 'push',
    state: 'off',
    lastEventAgo: null,
    message: 'Load the extension once to turn it on'
  },
  {
    id: 'github',
    label: 'GitHub',
    mode: 'poll',
    state: 'polling',
    lastEventAgo: 20,
    lastPollAgo: 1
  },
  { id: 'slack', label: 'Slack', mode: 'poll', state: 'polling', lastEventAgo: 52, lastPollAgo: 3 },
  {
    id: 'jira',
    label: 'Jira',
    mode: 'poll',
    state: 'error',
    lastEventAgo: 95,
    lastPollAgo: 9,
    message: 'The Atlassian MCP server did not answer'
  },
  { id: 'journal', label: 'Journal goals', mode: 'push', state: 'live', lastEventAgo: 410 },
  { id: 'claude', label: 'Claude sessions', mode: 'push', state: 'live', lastEventAgo: 20 }
]

/** Inputs that never emit; they only show a believable status in the sidebar. */
export function demoCollectors(clock: Clock): Collector[] {
  return DEMO_INPUTS.map((input) => {
    const ago = (minutes: number | null | undefined): number | null =>
      minutes === null || minutes === undefined ? null : clock.now() - minutes * 60_000
    return {
      id: input.id,
      label: input.label,
      mode: input.mode,
      start: () => {},
      stop: () => {},
      status: (): CollectorStatus => ({
        id: input.id,
        label: input.label,
        mode: input.mode,
        state: input.state,
        lastEventAt: ago(input.lastEventAgo),
        lastPollAt: ago(input.lastPollAgo),
        message: input.message ?? null
      })
    }
  })
}
