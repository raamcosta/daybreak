import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boardDay, linkKey, type LinkInfo, type PastDay, type PastDayRequest } from '@shared/board'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { BoardScreen, BoardTitle } from './BoardScreen'
import { BoardSidebar } from './BoardSidebar'
import { NOW, at, boardSnapshot, card, span } from './fixtures'
import { resetBoardView, shiftDay } from './useBoardView'

const TODAY = boardDay(NOW)
const YESTERDAY = shiftDay(TODAY, -1)
const DAY = 24 * 60 * 60 * 1000

let fake: FakeDaybreak

function pastDay(request: PastDayRequest, fields: Partial<PastDay> = {}): PastDay {
  const title = request.mode === 'replay' ? 'Replayed card' : 'Saved card'
  return {
    date: request.date,
    mode: request.mode,
    record: {
      date: request.date,
      at: at(23, 59) - DAY,
      topics: [],
      cards: [
        card('p1', title, { column: 'in_progress', lane: 'waiting_me' }),
        card('p2', 'An old ask', { isAsk: true })
      ],
      trail: [],
      spans: [span('s1', { start: at(9) - DAY, end: at(10) - DAY, cardId: 'p1' })],
      timeByCard: [{ cardId: 'p1', ms: 60 * 60_000, agentMs: 0 }],
      timeByApp: [{ app: 'Ghostty', ms: 60 * 60_000 }],
      timeByLabel: []
    },
    skipped: [],
    canReplay: true,
    hasSaved: true,
    message: null,
    ...fields
  }
}

beforeEach(() => {
  localStorage.clear()
  fake = installFakeDaybreak({
    'board:getSnapshot': () =>
      boardSnapshot({ cards: [card('live', 'Live card', { isAsk: true })] }),
    'board:pastDay': (request) => pastDay(request),
    'board:refresh': () => {}
  })
})

afterEach(() => {
  resetBoardView()
})

function renderBoard(): void {
  render(
    <TooltipProvider>
      <BoardTitle />
      <BoardScreen />
      <BoardSidebar />
    </TooltipProvider>
  )
}

describe('the day picker', () => {
  it('shows a past day read only, as it was saved, and goes back to today', async () => {
    renderBoard()
    expect(await screen.findByRole('article', { name: 'Live card' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'The day after' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Add task/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))

    const saved = await screen.findByRole('article', { name: 'Saved card' })
    expect(fake.calls('board:pastDay')).toEqual([{ date: YESTERDAY, mode: 'saved' }])
    expect(screen.queryByRole('article', { name: 'Live card' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('as it was saved that day')
    expect(screen.getByRole('button', { name: 'As it was' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    // Read only: nothing to drag, no ask buttons, no Add task or Refresh.
    expect(saved).not.toHaveAttribute('draggable', 'true')
    const ask = screen.getByRole('article', { name: 'An old ask' })
    expect(within(ask).queryByRole('button', { name: 'Keep' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add task/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check for new data now' })).not.toBeInTheDocument()

    fireEvent.click(saved)
    const details = screen.getByRole('complementary', { name: 'Details of Saved card' })
    expect(within(details).queryByRole('button', { name: 'Mark done' })).not.toBeInTheDocument()
    expect(within(details).queryByRole('button', { name: /Rename/ })).not.toBeInTheDocument()
    expect(within(details).queryByLabelText('Add a link')).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(await screen.findByRole('article', { name: 'Live card' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'How to show the day' })).not.toBeInTheDocument()
  })

  it("opens and resumes a past card's Claude sessions in herdr", async () => {
    const open = linkKey.claudeSession('s1')
    const closed = linkKey.claudeSession('s2')
    fake.answer('board:pastDay', (request: PastDayRequest) => {
      const day = pastDay(request)
      if (!day.record) return day
      const session = (key: string, title: string, pane: boolean): LinkInfo => ({
        key,
        title,
        url: null,
        state: null,
        tone: 'neutral',
        quote: null,
        pane: pane
          ? { workspaceId: 'w1', tabId: 't1', tab: 'review', name: null, status: 'idle' }
          : null,
        resumable: !pane
      })
      day.record.cards[0] = { ...day.record.cards[0], links: [open, closed] }
      day.record.links = [session(open, 'Open one', true), session(closed, 'Closed one', false)]
      return day
    })
    fake.answer('board:openInHerdr', () => {})
    renderBoard()
    await screen.findByRole('article', { name: 'Live card' })
    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))
    fireEvent.click(await screen.findByRole('article', { name: 'Saved card' }))
    const details = screen.getByRole('complementary', { name: 'Details of Saved card' })

    fireEvent.click(within(details).getByRole('button', { name: 'Claude · Open one in "review"' }))
    fireEvent.click(within(details).getByRole('button', { name: 'Claude · Closed one' }))

    await vi.waitFor(() =>
      expect(fake.calls('board:openInHerdr')).toEqual([{ key: open }, { key: closed }])
    )
    // Still read only: links can't be removed from a past card.
    expect(within(details).queryByRole('button', { name: /^Unlink/ })).toBeNull()
  })

  it("switches to today's rules, until I go back to today", async () => {
    renderBoard()
    await screen.findByRole('article', { name: 'Live card' })
    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))
    await screen.findByRole('article', { name: 'Saved card' })

    fireEvent.click(screen.getByRole('button', { name: "Today's rules" }))

    expect(await screen.findByRole('article', { name: 'Replayed card' })).toBeInTheDocument()
    expect(fake.calls('board:pastDay').at(-1)).toEqual({ date: YESTERDAY, mode: 'replay' })
    expect(screen.getByRole('status')).toHaveTextContent("replayed with today's rules")

    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))
    expect(await screen.findByRole('article', { name: 'Saved card' })).toBeInTheDocument()
  })

  it('only offers "As it was" for a day older than six months', async () => {
    renderBoard()
    await screen.findByRole('article', { name: 'Live card' })
    const old = shiftDay(TODAY, -200)

    fireEvent.change(screen.getByLabelText('Pick a day'), { target: { value: old } })

    expect(await screen.findByRole('article', { name: 'Saved card' })).toBeInTheDocument()
    expect(fake.calls('board:pastDay')).toEqual([{ date: old, mode: 'saved' }])
    expect(screen.getByRole('button', { name: "Today's rules" })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'As it was' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('says why a day has nothing to show, and how many decisions a replay left out', async () => {
    fake.answer('board:pastDay', (request: PastDayRequest) =>
      request.mode === 'saved'
        ? pastDay(request, { record: null, hasSaved: false, message: 'Nothing was saved that day' })
        : pastDay(request, {
            skipped: [{ ts: at(10), actor: 'you', op: 'done', cardId: 'x', why: 'No card' }]
          })
    )
    renderBoard()
    await screen.findByRole('article', { name: 'Live card' })
    fireEvent.click(screen.getByRole('button', { name: 'The day before' }))

    expect(
      await screen.findByText(/Nothing was saved that day. Pick "Today's rules"/)
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: "Today's rules" }))
    await screen.findByRole('article', { name: 'Replayed card' })
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 change by you or the AI no longer fit any card'
    )
  })
})
