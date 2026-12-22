import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  boardApi,
  type AnalyticsDay,
  type AnalyticsRequest,
  type BoardAnalytics
} from '@shared/board'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { requestAddTask } from '../board/addTask'
import { BoardScreen } from '../board/BoardScreen'
import { boardSnapshot } from '../board/fixtures'
import { resetBoardView } from '../board/useBoardView'
import { AnalyticsTab } from './AnalyticsTab'

const HOUR = 60 * 60_000
const MINUTE = 60_000
/** Thursday 26 November 2026, 15:40. */
const NOW = new Date(2026, 10, 26, 15, 40).getTime()

function eachDay(from: string, to: string): string[] {
  const days: string[] = []
  const [year, month, date] = from.split('-').map(Number)
  for (let offset = 0; ; offset++) {
    const day = new Date(year, month - 1, date + offset)
    const name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    if (name > to) return days
    days.push(name)
  }
}

const BUSY: Record<string, Partial<AnalyticsDay>> = {
  '2026-11-24': {
    mine: [
      { key: 'development', ms: 3 * HOUR },
      { key: 'no-card', ms: HOUR }
    ],
    agents: [{ key: 'development', ms: 2 * HOUR }],
    activeMs: 4 * HOUR,
    costUsd: 1.5
  },
  '2026-11-26': {
    mine: [
      { key: 'no-card', ms: 2 * HOUR },
      { key: 'meeting', ms: 30 * MINUTE }
    ],
    agents: [],
    activeMs: 2 * HOUR + 30 * MINUTE,
    costUsd: 0.25
  }
}

/** Answers like main would, with time on two days of the week of NOW. */
function analytics(request: AnalyticsRequest): BoardAnalytics {
  const days = eachDay(request.from, request.to).map((day): AnalyticsDay => ({
    day,
    start: null,
    mine: [],
    agents: [],
    mineByTopic: [],
    agentsByTopic: [],
    activeMs: 0,
    awayMs: 0,
    costUsd: day < '2026-11-20' ? null : 0,
    ...BUSY[day]
  }))
  const has = days.some((day) => BUSY[day.day])
  return {
    from: request.from,
    to: request.to,
    at: NOW,
    days,
    mine: has
      ? [
          { key: 'development', ms: 3 * HOUR },
          { key: 'no-card', ms: 3 * HOUR },
          { key: 'meeting', ms: 30 * MINUTE }
        ]
      : [],
    agents: has ? [{ key: 'development', ms: 2 * HOUR }] : [],
    mineByTopic: has
      ? [
          { topicId: 'onboarding', ms: 2 * HOUR },
          { topicId: null, ms: 4 * HOUR + 30 * MINUTE }
        ]
      : [],
    agentsByTopic: has ? [{ topicId: 'onboarding', ms: 2 * HOUR }] : [],
    topics: has ? [{ id: 'onboarding', name: 'Onboarding', colour: 2 }] : [],
    items: has
      ? [
          {
            key: 'development',
            cardId: 'c1',
            topicId: 'onboarding',
            title: 'Dark mode',
            ms: 2 * HOUR,
            agentMs: 2 * HOUR
          },
          {
            key: 'development',
            cardId: 'c2',
            topicId: null,
            title: 'Sync timeout',
            ms: HOUR,
            agentMs: 0
          },
          { key: 'no-card', cardId: null, topicId: null, title: 'Slack', ms: 3 * HOUR, agentMs: 0 },
          {
            key: 'meeting',
            cardId: null,
            topicId: null,
            title: 'Daily',
            ms: 30 * MINUTE,
            agentMs: 0
          }
        ]
      : [],
    costKeptFrom: '2026-11-20'
  }
}

let fake: FakeDaybreak

beforeEach(() => {
  fake = installFakeDaybreak({ 'board:analytics': analytics })
})

afterEach(() => {
  vi.useRealTimers()
  resetBoardView()
})

async function renderTab(onOpenDay?: (day: string) => void): Promise<void> {
  render(
    <TooltipProvider>
      <AnalyticsTab api={boardApi(window.daybreak)} now={NOW} onOpenDay={onOpenDay} />
    </TooltipProvider>
  )
  await screen.findByRole('region', { name: 'Your time per day' })
}

describe('Analytics tab', () => {
  it("asks for this week and the year, and shows the week's figures", async () => {
    await renderTab()

    expect(fake.calls('board:analytics')).toEqual([
      { from: '2026-11-23', to: '2026-11-29' },
      { from: '2025-11-24', to: '2026-11-26' }
    ])
    expect(screen.getByText('23 – 29 Nov 2026')).toBeInTheDocument()
    expect(screen.getByLabelText('Your time')).toHaveTextContent('6h 30m')
    expect(screen.getByLabelText('Not on a card')).toHaveTextContent('46%')
    expect(screen.getByLabelText('Agent time')).toHaveTextContent('2h 00m')
    expect(screen.getByLabelText('Daybreak cost')).toHaveTextContent('$1.75')
  })

  it('shows a bar per day, with future days not clickable, and opens a day on click', async () => {
    const onOpenDay = vi.fn()
    await renderTab(onOpenDay)
    const bars = within(screen.getByRole('region', { name: 'Your time per day' }))

    const tuesday = bars.getByRole('button', { name: 'Tue 24 Nov: 4h 00m' })
    expect(bars.getByRole('button', { name: 'Fri 27 Nov: 0m' })).toBeDisabled()
    fireEvent.click(tuesday)
    expect(onOpenDay).toHaveBeenCalledWith('2026-11-24')
  })

  it('lists the cards behind a label, and time on no card by app', async () => {
    await renderTab()
    const share = within(screen.getByRole('region', { name: 'Share by label' }))

    expect(share.getByRole('button', { name: /^Not on a card\s*3h 00m · 46%/ })).toBeInTheDocument()
    fireEvent.click(share.getByRole('button', { name: /^Development\s*\d/ }))
    const cards = within(share.getByRole('region', { name: 'Development: what it went on' }))
    expect(cards.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Dark mode2h 00m',
      'Sync timeout1h 00m'
    ])

    fireEvent.click(share.getByRole('button', { name: 'Not on a card: 3h 00m' }))
    expect(share.getByRole('region', { name: 'Not on a card, by app' })).toHaveTextContent(
      'Slack3h 00m'
    )
    fireEvent.click(share.getByRole('button', { name: /^Meeting\s*\d/ }))
    expect(share.getByText('Daily')).toBeInTheDocument()
    expect(share.getByText(/calendar, no card/)).toBeInTheDocument()
  })

  it('splits the time by topic, with "No topic" in grey, and lists the cards of a topic', async () => {
    await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'By topic' }))
    const share = within(screen.getByRole('region', { name: 'Share by topic' }))

    expect(share.getByRole('button', { name: /^Onboarding\s*2h 00m · 31%/ })).toBeInTheDocument()
    expect(share.getByRole('button', { name: /^No topic\s*4h 30m · 69%/ })).toBeInTheDocument()
    fireEvent.click(share.getByRole('button', { name: /^Onboarding\s*\d/ }))
    const cards = within(share.getByRole('region', { name: 'Onboarding: what it went on' }))
    expect(cards.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Dark mode2h 00m'
    ])
    fireEvent.click(share.getByRole('button', { name: /^No topic\s*\d/ }))
    expect(share.getByRole('region', { name: 'No topic: what it went on' })).toHaveTextContent(
      'Slack3h 00m'
    )
  })

  it("switches to agents' time", async () => {
    await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }))

    const bars = within(screen.getByRole('region', { name: 'Agent time per day' }))
    expect(bars.getByRole('button', { name: 'Tue 24 Nov: 2h 00m of agent time' })).toBeEnabled()
    const share = within(screen.getByRole('region', { name: 'Share by label' }))
    fireEvent.click(share.getByRole('button', { name: /^Development\s*\d/ }))
    expect(share.getAllByRole('listitem').at(-1)).toHaveTextContent('Dark mode2h 00m')
  })

  it('moves between weeks and months', async () => {
    await renderTab()
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    expect(await screen.findByText('16 – 22 Nov 2026')).toBeInTheDocument()
    expect(fake.calls('board:analytics').at(-1)).toEqual({ from: '2026-11-16', to: '2026-11-22' })
    expect(await screen.findByText('No time tracked in this range.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    expect(await screen.findByText('November 2026')).toBeInTheDocument()
    expect(fake.calls('board:analytics').at(-1)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(await screen.findByRole('button', { name: 'Tue 24 Nov: 4h 00m' })).toBeInTheDocument()
  })

  it('shows the year as squares with their main label, and opens a day on click', async () => {
    const onOpenDay = vi.fn()
    await renderTab(onOpenDay)
    const year = within(await screen.findByRole('group', { name: 'Your year' }))

    expect(year.getAllByRole('button')).toHaveLength(368)
    const square = year.getByRole('button', {
      name: 'Tue 24 Nov: 4h 00m, main label Development'
    })
    fireEvent.mouseEnter(square)
    expect(
      screen.getByText('Tue 24 Nov: 4h 00m, main label Development', { selector: 'span' })
    ).toBeInTheDocument()
    fireEvent.click(year.getByRole('button', { name: 'Thu 26 Nov: 2h 30m, main label Meeting' }))
    expect(onOpenDay).toHaveBeenCalledWith('2026-11-26')
  })

  it('does nothing on click when no one asked to open days', async () => {
    await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Tue 24 Nov: 4h 00m' }))
    expect(screen.getByRole('region', { name: 'Your time per day' })).toBeInTheDocument()
  })

  it('reloads every minute', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await renderTab()
    const before = fake.calls('board:analytics').length
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(fake.calls('board:analytics').length).toBe(before + 2)
  })

  it('shows an error when main cannot answer', async () => {
    fake.answer('board:analytics', () => Promise.reject(new Error('The Board is not running')))
    render(
      <TooltipProvider>
        <AnalyticsTab api={boardApi(window.daybreak)} now={NOW} />
      </TooltipProvider>
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('The Board is not running')
  })
})

describe('Board screen tabs', () => {
  it('switches to Analytics and back, and opens a clicked day on the Board', async () => {
    const snapshot = boardSnapshot({ date: '2026-11-26', at: NOW })
    fake.answer('board:getSnapshot', () => snapshot)
    render(<BoardScreen />)
    const tabs = await screen.findByRole('tablist', { name: 'Board views' })
    expect(within(tabs).getByRole('tab', { name: 'Day' })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Analytics' }))
    expect(await screen.findByRole('region', { name: 'Analytics' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Tue 24 Nov: 4h 00m' }))

    await waitFor(() =>
      expect(fake.calls('board:pastDay')).toContainEqual(
        expect.objectContaining({ date: '2026-11-24' })
      )
    )
    expect(screen.queryByRole('region', { name: 'Analytics' })).not.toBeInTheDocument()
  })

  it('goes back to the Day tab and opens the new task field when Add task is pressed', async () => {
    fake.answer('board:getSnapshot', () => boardSnapshot({ date: '2026-11-26', at: NOW }))
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Analytics' }))
    await screen.findByRole('region', { name: 'Analytics' })

    act(() => requestAddTask())

    expect(await screen.findByLabelText('New task')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Day' })).toHaveAttribute('aria-selected', 'true')
  })
})
