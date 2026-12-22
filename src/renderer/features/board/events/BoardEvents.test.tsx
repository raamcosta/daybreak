import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  boardApi,
  boardDay,
  dayRange,
  type BoardEvent,
  type BoardInspect,
  type BoardThinking,
  type ClaudeUseTotal
} from '@shared/board'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { BoardTitle } from '../BoardScreen'
import { NOW, boardSnapshot } from '../fixtures'
import { BoardEventsScreen } from './BoardEventsScreen'
import { isBoardEventsWindow } from './openBoardEvents'

function event(
  id: string,
  source: BoardEvent['source'],
  kind: string,
  payload: unknown,
  ago = 0
): BoardEvent {
  return { id, source, kind, ts: NOW - ago, payload, keys: [] }
}

const studio = event(
  'e1',
  'mac',
  'app-focus',
  { bundleId: 'com.google.android.studio', name: 'Android Studio' },
  60_000
)
const title = event(
  'e2',
  'mac',
  'window',
  {
    bundleId: 'com.google.android.studio',
    name: 'Android Studio',
    title: 'AcmeApp – DarkModeController.kt',
    private: false
  },
  50_000
)
const slack = {
  ...event(
    'e3',
    'slack',
    'message',
    {
      channelName: 'release',
      author: 'Alice',
      text: 'When does 3.12 ship?'
    },
    40_000
  ),
  keys: ['slack:https://x.slack.com/p1']
}

const thinking: BoardThinking = {
  at: NOW,
  activity: { state: 'active', since: NOW - 3_600_000 },
  span: {
    id: 's1',
    kind: 'me',
    label: 'Android Studio · AcmeApp',
    start: NOW - 60_000,
    card: null
  },
  observation: {
    kind: 'me',
    label: 'Android Studio · AcmeApp',
    describe: 'in Android Studio',
    context: {
      app: { bundleId: 'com.google.android.studio', name: 'Android Studio' },
      windowTitle: 'AcmeApp – DarkModeController.kt',
      herdr: null,
      repo: null,
      chrome: null,
      private: false
    },
    matchKeys: [],
    joinKeys: [],
    branchKey: null,
    sessionKey: null,
    titleHint: null
  },
  pending: null,
  focus: { card: null, since: NOW - 60_000, dueAt: NOW + 30_000, settled: false },
  focused: { id: 'c', title: 'Sync timeout', column: 'in_progress', lane: 'focused' },
  session: null
}

function inspect(overrides: Partial<BoardInspect> = {}): BoardInspect {
  return {
    events: [studio, title, slack],
    trail: [
      {
        cardId: 'c',
        cardTitle: 'Sync timeout',
        cardLabel: 'support',
        ts: NOW - 30_000,
        actor: 'rules',
        text: 'Moved to Focused',
        eventIds: []
      }
    ],
    thinking,
    reasoner: null,
    ...overrides
  }
}

let fake: FakeDaybreak

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  fake = installFakeDaybreak({
    'board:inspect': () => inspect(),
    'board:getSnapshot': () => boardSnapshot(),
    'board:refresh': () => undefined,
    'board:openInspector': () => ({ opened: true })
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function show(): void {
  render(<BoardEventsScreen api={boardApi(window.daybreak)} />)
}

describe('Board events', () => {
  it('lists every event newest first, each in one line, and loads the latest 500', async () => {
    show()
    const list = await screen.findByRole('list', { name: 'Events' })
    const rows = within(list).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('#release · Alice: When does 3.12 ship?'),
      expect.stringContaining('Android Studio: AcmeApp – DarkModeController.kt'),
      expect.stringContaining('Android Studio')
    ])
    expect(fake.calls('board:inspect')).toEqual([{ limit: 500 }])
  })

  it('shows what the Board thinks now: the span, its card, the keys and when focus moves', async () => {
    show()
    const panel = await screen.findByLabelText('What the Board thinks now')
    expect(panel).toHaveTextContent('Android Studio · AcmeApp')
    expect(panel).toHaveTextContent('none: this time is not linked')
    expect(panel).toHaveTextContent('none, so no card can be found or made')
    expect(panel).toHaveTextContent('Sync timeout · Focused')
    expect(panel).toHaveTextContent('this time (no card) empties Focused in 30 s')
    expect(panel).toHaveTextContent('AcmeApp – DarkModeController.kt')
  })

  it('adds events as they come, and keeps the list still while paused', async () => {
    show()
    const list = await screen.findByRole('list', { name: 'Events' })
    fake.emit('board:inspector', {
      events: [
        event('e4', 'jira', 'issue', {
          key: 'ABC-456',
          summary: 'Dark mode',
          status: 'Ready for Testing'
        })
      ],
      trail: [],
      thinking,
      reasoner: null
    })
    expect(within(list).getAllByRole('button')[0]).toHaveTextContent(
      'ABC-456 Dark mode · Ready for Testing'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Stop the list moving' }))
    fake.emit('board:inspector', {
      events: [
        event('e5', 'git', 'branch', { repoName: 'app', branch: 'main', previous: 'fix/x' })
      ],
      trail: [],
      thinking,
      reasoner: null
    })
    expect(screen.getByText('Paused · 1 new')).toBeInTheDocument()
    expect(within(list).getAllByRole('button')[0]).toHaveTextContent('ABC-456')

    fireEvent.click(screen.getByRole('button', { name: 'Follow new events' }))
    expect(
      within(screen.getByRole('list', { name: 'Events' })).getAllByRole('button')[0]
    ).toHaveTextContent('app: fix/x → main')
  })

  it('filters by source and by search, and opens an event to show its keys and payload', async () => {
    show()
    await screen.findByRole('list', { name: 'Events' })
    fireEvent.click(screen.getByRole('button', { name: 'Slack 1' }))
    let rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('button')
    expect(rows).toHaveLength(1)

    fireEvent.click(rows[0])
    expect(screen.getByText('slack:https://x.slack.com/p1')).toBeInTheDocument()
    expect(screen.getByText(/"author": "Alice"/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Slack 1' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search events' }), {
      target: { value: 'darkmode' }
    })
    rows = within(screen.getByRole('list', { name: 'Events' })).getAllByRole('button')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('DarkModeController.kt')
  })

  it("lists the cards' decisions, with who made them and the card's label", async () => {
    show()
    fireEvent.click(await screen.findByRole('tab', { name: 'Decisions 1' }))
    const list = screen.getByRole('list', { name: 'Decisions' })
    expect(list).toHaveTextContent('Rules')
    expect(list).toHaveTextContent('Sync timeout Support Moved to Focused')
  })

  it("shows what the Board's AI runs used today, per kind, and yesterday's total", async () => {
    const today = boardDay(NOW)
    const yesterday = boardDay(dayRange(today).start - 1)
    const total = (day: string, kind: string, runs: number, costUsd: number): ClaudeUseTotal => ({
      day,
      kind,
      runs,
      inputTokens: 1_000,
      outputTokens: 2_000,
      cacheReadTokens: 30_000,
      cacheWriteTokens: 4_000,
      costUsd
    })
    fake.answer('board:usage', () => ({
      totals: [
        total(yesterday, 'slack', 40, 0.2),
        total(today, 'slack', 12, 0.05),
        total(today, 'reasoner', 3, 0.3)
      ],
      runs: [
        {
          at: NOW - 60_000,
          kind: 'reasoner',
          model: 'sonnet',
          durationMs: 42_000,
          inputTokens: 9_000,
          outputTokens: 600,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.1,
          status: 'ok'
        }
      ]
    }))
    show()
    fireEvent.click(await screen.findByRole('tab', { name: 'AI use' }))

    const use = await screen.findByRole('region', { name: 'AI use' })
    const rows = within(use)
      .getAllByRole('row')
      .map((row) => row.textContent)
    expect(rows).toEqual([
      'TodayRunsTokens≈ Cost',
      'Slack check1237k$0.05',
      'Board decisions337k$0.30',
      'All1574k$0.35'
    ])
    expect(use).toHaveTextContent('Yesterday: 40 runs · 37k tokens · ≈ $0.20')
    expect(use).toHaveTextContent("On a subscription you don't pay it")
    expect(within(use).getByRole('list', { name: 'AI runs' })).toHaveTextContent(
      'Board decisions · sonnet'
    )
    expect(fake.calls('board:usage')).toEqual([{ from: yesterday, to: today }])
  })
})

describe('Opening Board events', () => {
  it('opens its window from the Board, or a new tab when there are no windows', async () => {
    render(
      <TooltipProvider>
        <BoardTitle />
      </TooltipProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Open Board events' }))
    await vi.waitFor(() => expect(fake.calls('board:openInspector')).toHaveLength(1))

    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    fake.answer('board:openInspector', () => ({ opened: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Board events' }))
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledWith(expect.stringMatching(/#board-events$/), '_blank')
    )
    open.mockRestore()
  })

  it('shows only Board events for its hash', () => {
    expect(isBoardEventsWindow({ hash: '#board-events' })).toBe(true)
    expect(isBoardEventsWindow({ hash: '' })).toBe(false)
  })
})
