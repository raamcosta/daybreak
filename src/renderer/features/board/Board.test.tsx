import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkKey, type BoardSnapshot, type CollectorStatus, type LinkInfo } from '@shared/board'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { requestAddTask } from './addTask'
import { BoardScreen, BoardTitle } from './BoardScreen'
import { BoardSettingsSection } from './BoardSettingsSection'
import { BoardSidebar, BoardSidebarFooter } from './BoardSidebar'
import { DayRibbon } from './DayRibbon'
import { NOW, at, boardSnapshot, card, span, topic } from './fixtures'

const PR = 'https://github.com/example/app/pull/330'
const SLACK = 'https://x.slack.com/p1'

function ctx(app: string): NonNullable<BoardSnapshot['now']>['context'] {
  return {
    app: { bundleId: app, name: app },
    windowTitle: null,
    herdr: null,
    repo: null,
    chrome: null,
    private: false
  }
}

function input(
  fields: Partial<CollectorStatus> & Pick<CollectorStatus, 'id' | 'label'>
): CollectorStatus {
  return {
    mode: 'push',
    state: 'live',
    lastEventAt: NOW,
    lastPollAt: null,
    message: null,
    ...fields
  }
}

function dayWithCards(): BoardSnapshot {
  return boardSnapshot({
    cards: [
      card('a', 'Plan the sprint demo', { fromYesterday: true }),
      card('b', 'Answer Alice', { isAsk: true, links: [linkKey.slack(SLACK)] }),
      card('c', 'Sync timeout', {
        column: 'in_progress',
        lane: 'focused',
        colour: 1,
        links: [linkKey.pr(PR), linkKey.ticket('ABC-101')]
      }),
      card('d', 'Popup window', {
        column: 'in_progress',
        lane: 'agents',
        links: [linkKey.herdrPane('p1')]
      }),
      card('e', 'Crash fix', { column: 'done', doneAt: at(11, 20) })
    ],
    trail: [
      {
        cardId: 'c',
        ts: at(9, 5),
        actor: 'rules',
        text: 'You switched to its branch',
        eventIds: []
      },
      { cardId: 'c', ts: at(15, 12), actor: 'rules', text: 'You came back to it', eventIds: [] }
    ],
    spans: [
      span('s1', { start: at(9), end: at(10), cardId: 'c', context: ctx('Android Studio') }),
      span('s2', { start: at(15), end: null, cardId: 'c', context: ctx('Ghostty') }),
      span('s3', { start: at(15, 10), end: null, kind: 'agent', cardId: 'd', label: 'Claude' })
    ],
    now: {
      context: ctx('Ghostty'),
      label: 'Ghostty · app',
      kind: 'me',
      cardId: 'c',
      since: at(15)
    },
    timeByCard: [
      { cardId: 'c', ms: 100 * 60_000, agentMs: 0 },
      { cardId: 'd', ms: 0, agentMs: 30 * 60_000 }
    ],
    timeByApp: [
      { app: 'Android Studio', ms: 60 * 60_000 },
      { app: 'Ghostty', ms: 40 * 60_000 }
    ],
    links: [
      {
        key: linkKey.pr(PR),
        title: 'Search',
        url: null,
        state: 'CI passing',
        tone: 'ok',
        quote: null,
        pane: null,
        resumable: false
      },
      {
        key: linkKey.herdrPane('p1'),
        title: 'popup',
        url: null,
        state: 'working',
        tone: 'agent',
        quote: null,
        pane: { workspaceId: 'w1', tabId: 't5', tab: 'popup', name: null, status: 'working' },
        resumable: false
      },
      {
        key: linkKey.slack(SLACK),
        title: '#release',
        url: null,
        state: null,
        tone: 'neutral',
        quote: { author: 'Alice', text: 'When does 3.12 ship?', ts: at(14, 47) },
        pane: null,
        resumable: false
      }
    ]
  })
}

function openMoveMenu(details: HTMLElement): void {
  fireEvent.pointerDown(within(details).getByRole('button', { name: 'Move to…' }), {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse'
  })
}

function fakeDataTransfer(): Pick<DataTransfer, 'setData' | 'getData' | 'types'> & {
  effectAllowed: string
  dropEffect: string
} {
  const data = new Map<string, string>()
  return {
    setData: (type, value) => {
      data.set(type, value)
    },
    getData: (type) => data.get(type) ?? '',
    get types() {
      return [...data.keys()]
    },
    effectAllowed: 'all',
    dropEffect: 'none'
  }
}

let fake: FakeDaybreak
let current: BoardSnapshot

beforeEach(() => {
  localStorage.clear()
  current = dayWithCards()
  fake = installFakeDaybreak({
    'board:getSnapshot': () => current,
    'board:moveCard': () => {},
    'board:renameCard': () => {},
    'board:linkCard': () => {},
    'board:unlinkCard': () => {},
    'board:linkTime': () => {},
    'board:unlinkTime': () => {},
    'board:markAway': () => {},
    'board:labelCard': () => {},
    'board:markDone': () => {},
    'board:keepAsk': () => {},
    'board:dismissAsk': () => {},
    'board:addCard': (request) => card('new', request.title),
    'board:setSettings': (patch) => ({ ...current.settings, ...patch }),
    'board:pause': () => {},
    'board:resume': () => {},
    'board:refresh': () => {},
    'board:setCardTopic': () => {},
    'board:createTopic': (request) => topic('t-new', request.name),
    'board:renameTopic': () => {},
    'board:closeTopic': () => {},
    'board:mergeTopic': () => {},
    'board:ask': () => ({
      id: 'plan-1',
      note: 'I will split the analytics review off.',
      steps: ['Add "Review analytics PR #512" to Waiting for me, with PR #512', 'Mark it done']
    }),
    'board:applyAsk': () => ({ ok: true, applied: 2 }),
    'board:openInHerdr': () => {},
    'board:openNewClaude': () => ({ workspace: 'Acme Web', tab: 'Popup window' })
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Board topics', () => {
  beforeEach(() => {
    current.topics = [topic('onboarding', 'Onboarding'), topic('release', 'Release 1.7')]
    current.cards[0] = { ...current.cards[0], topicId: 'onboarding' }
    current.cards[2] = { ...current.cards[2], topicId: 'onboarding' }
  })

  it('shows the topic on its cards, and a click shows only that topic until "Show all"', async () => {
    render(<BoardScreen />)
    const reader = await screen.findByRole('article', { name: 'Sync timeout' })
    expect(reader).toHaveTextContent('Onboarding')

    fireEvent.click(
      within(reader).getByRole('button', {
        name: 'Topic: Onboarding. Show only this topic'
      })
    )
    expect(screen.getAllByRole('article').map((each) => each.getAttribute('aria-label'))).toEqual([
      'Plan the sprint demo',
      'Sync timeout'
    ])
    // A click on the chip filters; it doesn't open the card.
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    const bar = screen.getByRole('group', { name: 'Topics' })
    expect(bar).toHaveTextContent('2 cards')

    fireEvent.click(within(bar).getByRole('button', { name: 'Show all' }))
    expect(screen.getAllByRole('article')).toHaveLength(5)
    fireEvent.click(within(bar).getByRole('button', { name: 'Release 1.7' }))
    expect(screen.queryAllByRole('article')).toHaveLength(0)
  })

  it('renames and closes the topic shown', async () => {
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Sync timeout' })
    const bar = screen.getByRole('group', { name: 'Topics' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Onboarding' }))

    fireEvent.click(within(bar).getByRole('button', { name: 'Rename' }))
    fireEvent.change(within(bar).getByLabelText('Topic name'), {
      target: { value: 'Dark mode' }
    })
    fireEvent.click(within(bar).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:renameTopic')).toEqual([
        { topicId: 'onboarding', name: 'Dark mode' }
      ])
    )
    fireEvent.click(within(bar).getByRole('button', { name: 'Close topic' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:closeTopic')).toEqual([{ topicId: 'onboarding', closed: true }])
    )
  })

  it('merges the topic shown into another open topic', async () => {
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Sync timeout' })
    const bar = screen.getByRole('group', { name: 'Topics' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Onboarding' }))

    fireEvent.pointerDown(within(bar).getByRole('button', { name: 'Merge into' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    const menu = await screen.findByRole('menu', { name: 'Merge into' })
    expect(within(menu).queryByRole('menuitem', { name: 'Onboarding' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Release 1.7' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:mergeTopic')).toEqual([{ topicId: 'onboarding', intoId: 'release' }])
    )
    expect(within(bar).getByRole('button', { name: 'Release 1.7' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('asks the AI for a change to a card, shows its plan, and applies it only on Apply', async () => {
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Sync timeout' }))
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    fireEvent.change(within(details).getByLabelText('What should change'), {
      target: { value: 'split the analytics review off' }
    })
    fireEvent.click(within(details).getByRole('button', { name: 'Ask' }))

    const plan = await within(details).findByRole('group', { name: "The AI's plan" })
    expect(fake.calls('board:ask')).toEqual([
      { cardId: 'c', text: 'split the analytics review off' }
    ])
    expect(plan).toHaveTextContent('I will split the analytics review off.')
    expect(
      within(plan)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['Add "Review analytics PR #512" to Waiting for me, with PR #512', 'Mark it done'])
    expect(fake.calls('board:applyAsk')).toEqual([])

    fireEvent.click(within(plan).getByRole('button', { name: 'Apply' }))
    await vi.waitFor(() => expect(fake.calls('board:applyAsk')).toEqual([{ id: 'plan-1' }]))
    expect(await within(details).findByLabelText('What should change')).toHaveValue('')
  })

  it('says nothing changed when a step of the plan is refused', async () => {
    fake.answer('board:applyAsk', () => ({ ok: false, failed: 'Mark it done' }))
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Sync timeout' }))
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    fireEvent.change(within(details).getByLabelText('What should change'), {
      target: { value: 'finish it' }
    })
    fireEvent.click(within(details).getByRole('button', { name: 'Ask' }))
    const plan = await within(details).findByRole('group', { name: "The AI's plan" })
    fireEvent.click(within(plan).getByRole('button', { name: 'Apply' }))

    expect(await within(plan).findByRole('alert')).toHaveTextContent(
      'Nothing changed: this step was refused: Mark it done'
    )
    expect(within(plan).queryByRole('button', { name: 'Apply' })).toBeNull()
  })

  it('puts a card in a topic from its right-click menu, or starts a new one for it', async () => {
    render(<BoardScreen />)
    fireEvent.contextMenu(await screen.findByRole('article', { name: 'Popup window' }))
    const menu = await screen.findByRole('menu', { name: 'Move Popup window' })
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'Release 1.7' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:setCardTopic')).toEqual([{ cardId: 'd', topicId: 'release' }])
    )

    fireEvent.contextMenu(screen.getByRole('article', { name: 'Popup window' }))
    fireEvent.click(
      within(await screen.findByRole('menu', { name: 'Move Popup window' })).getByRole('menuitem', {
        name: 'New topic…'
      })
    )
    const details = await screen.findByRole('complementary', { name: 'Details of Popup window' })
    fireEvent.change(within(details).getByLabelText('New topic'), {
      target: { value: 'Popups' }
    })
    fireEvent.click(within(details).getByRole('button', { name: 'Add' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:createTopic')).toEqual([{ name: 'Popups', cardId: 'd' }])
    )
  })

  it("changes a card's topic from its details, and says the topic is mine then", async () => {
    current.cards[2] = {
      ...current.cards[2],
      locks: { place: false, title: false, label: false, topic: true }
    }
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Sync timeout' }))
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    expect(details).toHaveTextContent("won't change the topic of this card")
    fireEvent.pointerDown(
      within(details).getByRole('button', { name: 'Topic: Onboarding. Change it' }),
      { button: 0, ctrlKey: false, pointerType: 'mouse' }
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: 'No topic' }))
    await vi.waitFor(() =>
      expect(fake.calls('board:setCardTopic')).toEqual([{ cardId: 'c', topicId: null }])
    )
  })
})

describe('Board screen', () => {
  it("shows each card of today's snapshot in its column and lane, with its links and time", async () => {
    render(<BoardScreen />)

    const today = await screen.findByRole('region', { name: 'Today' })
    expect(
      within(today).getByRole('article', { name: 'Plan the sprint demo' })
    ).not.toHaveTextContent('From yesterday')
    const ask = within(today).getByRole('article', { name: 'Answer Alice' })
    expect(ask).toHaveTextContent('New ask')
    expect(ask).toHaveTextContent('"When does 3.12 ship?" · Alice, 14:47')

    const focused = within(screen.getByRole('region', { name: 'Focused' })).getByRole('article')
    expect(focused).toHaveTextContent('Sync timeout')
    expect(focused).toHaveTextContent('1h 40m today')
    expect(focused).toHaveTextContent('PR #330')
    expect(focused).not.toHaveTextContent('CI passing')
    expect(focused).toHaveTextContent('ABC-101')
    expect(focused).toHaveTextContent('You came back to it · 15:12')

    const agents = within(screen.getByRole('region', { name: 'Agents working' })).getByRole(
      'article'
    )
    expect(agents).toHaveTextContent('Claude in herdr "popup" · working 30 min')

    expect(screen.getByRole('region', { name: 'Waiting for me' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Waiting on others' })).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByRole('article', {
        name: 'Crash fix'
      })
    ).toHaveTextContent('Done at 11:20')
    expect(screen.getByRole('img', { name: 'Now, 15:40' })).toBeInTheDocument()
  })

  it('collapses a column to its name and count, and opens it again, also after a restart', async () => {
    const { unmount } = render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Crash fix' })

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Done' }))
    const done = screen.getByRole('region', { name: 'Done' })
    expect(within(done).queryByRole('article')).not.toBeInTheDocument()
    expect(within(done).getByRole('button', { name: 'Expand Done' })).toHaveTextContent('1Done')
    expect(screen.getByRole('article', { name: 'Plan the sprint demo' })).toBeInTheDocument()

    unmount()
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Plan the sprint demo' })
    expect(screen.queryByRole('article', { name: 'Crash fix' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Expand Done' }))
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByRole('article', {
        name: 'Crash fix'
      })
    ).toBeInTheDocument()
  })

  it('collapses one lane of In progress and leaves the others open', async () => {
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Sync timeout' })

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Agents working' }))
    const agents = screen.getByRole('region', { name: 'Agents working' })
    expect(within(agents).queryByRole('article')).not.toBeInTheDocument()
    expect(agents).toHaveTextContent('1')
    expect(screen.getByRole('article', { name: 'Sync timeout' })).toBeInTheDocument()

    fireEvent.click(within(agents).getByRole('button', { name: 'Expand Agents working' }))
    expect(screen.getByRole('article', { name: 'Popup window' })).toBeInTheDocument()
  })

  it('opens Today when a task is added while it is collapsed', async () => {
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Plan the sprint demo' })
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Today' }))
    expect(screen.queryByRole('article', { name: 'Plan the sprint demo' })).not.toBeInTheDocument()

    act(() => requestAddTask())
    expect(await screen.findByRole('article', { name: 'Plan the sprint demo' })).toBeInTheDocument()
  })

  it('keeps an ask, sends it away as not mine, or marks it already done', async () => {
    render(<BoardScreen />)
    const ask = await screen.findByRole('article', { name: 'Answer Alice' })

    fireEvent.click(within(ask).getByRole('button', { name: 'Keep' }))
    fireEvent.click(within(ask).getByRole('button', { name: 'Not mine' }))
    fireEvent.click(within(ask).getByRole('button', { name: 'Already done' }))

    expect(fake.calls('board:keepAsk')).toEqual([{ cardId: 'b' }])
    expect(fake.calls('board:dismissAsk')).toEqual([{ cardId: 'b' }])
    expect(fake.calls('board:markDone')).toEqual([{ cardId: 'b' }])
  })

  it('moves the selected card with Move to…, and drops a card on a lane', async () => {
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Plan the sprint demo' }))
    openMoveMenu(screen.getByRole('complementary', { name: 'Details of Plan the sprint demo' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Waiting on others' }))

    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(screen.getByRole('article', { name: 'Crash fix' }), { dataTransfer })
    const lane = screen.getByRole('region', { name: 'Waiting for me' })
    fireEvent.dragOver(lane, { dataTransfer })
    fireEvent.drop(lane, { dataTransfer })

    await vi.waitFor(() => expect(fake.calls('board:placeCard')).toHaveLength(1))
    expect(fake.calls('board:moveCard')).toEqual([
      { cardId: 'a', column: 'in_progress', lane: 'waiting_others' }
    ])
    expect(fake.calls('board:placeCard')).toEqual([
      { cardId: 'e', column: 'in_progress', lane: 'waiting_me', beforeId: null }
    ])
  })

  it('drops a card between two others, shown by a line, in another place or its own', async () => {
    render(<BoardScreen />)
    const plan = await screen.findByRole('article', { name: 'Plan the sprint demo' })
    const answer = screen.getByRole('article', { name: 'Answer Alice' })
    const box = (top: number): DOMRect =>
      ({
        top,
        bottom: top + 40,
        height: 40,
        left: 0,
        right: 200,
        width: 200,
        x: 0,
        y: top
      }) as DOMRect
    vi.spyOn(plan, 'getBoundingClientRect').mockReturnValue(box(0))
    vi.spyOn(answer, 'getBoundingClientRect').mockReturnValue(box(50))
    const dataTransfer = fakeDataTransfer()
    // jsdom has no DragEvent, so the pointer position has to be put on by hand.
    const at = (
      type: 'dragOver' | 'drop',
      over: HTMLElement,
      clientY: number,
      data = dataTransfer
    ): void => {
      const event = createEvent[type](over, { dataTransfer: data })
      Object.defineProperty(event, 'clientY', { value: clientY })
      fireEvent(over, event)
    }
    const dragTo = (name: string, over: HTMLElement, clientY: number): void => {
      const data = fakeDataTransfer()
      fireEvent.dragStart(screen.getByRole('article', { name }), { dataTransfer: data })
      fireEvent.dragEnter(over, { dataTransfer: data })
      at('dragOver', over, clientY, data)
      at('drop', over, clientY, data)
    }

    fireEvent.dragStart(screen.getByRole('article', { name: 'Crash fix' }), { dataTransfer })
    fireEvent.dragEnter(answer, { dataTransfer })
    at('dragOver', answer, 55)
    expect(screen.getByRole('separator', { name: 'Drop here' }).nextElementSibling).toBe(answer)
    at('drop', answer, 55)
    dragTo('Answer Alice', plan, 10)
    dragTo('Plan the sprint demo', answer, 60)

    await vi.waitFor(() => expect(fake.calls('board:placeCard')).toHaveLength(2))
    expect(fake.calls('board:placeCard')).toEqual([
      { cardId: 'e', column: 'today', lane: null, beforeId: 'b' },
      { cardId: 'b', column: 'today', lane: null, beforeId: 'a' }
    ])
    expect(screen.queryByRole('separator', { name: 'Drop here' })).toBeNull()
  })

  it('moves a card from its right-click menu, to another column or another lane', async () => {
    render(<BoardScreen />)
    fireEvent.contextMenu(await screen.findByRole('article', { name: 'Sync timeout' }))
    const menu = await screen.findByRole('menu', { name: 'Move Sync timeout' })
    const places = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent)
    expect(places).toContain('Today')
    expect(places).toContain('Done')
    expect(places).not.toContain('Focused')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Waiting on others' }))

    await vi.waitFor(() => expect(fake.calls('board:moveCard')).toHaveLength(1))
    expect(fake.calls('board:moveCard')).toEqual([
      { cardId: 'c', column: 'in_progress', lane: 'waiting_others' }
    ])
  })

  it('offers Ongoing and Parked, and sends a card to the bottom of its lane', async () => {
    render(<BoardScreen />)
    fireEvent.contextMenu(await screen.findByRole('article', { name: 'Sync timeout' }))
    const menu = await screen.findByRole('menu', { name: 'Move Sync timeout' })
    const items = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent)
    expect(items).toContain('Ongoing')
    expect(items).toContain('Parked')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to the bottom of Focused' }))

    await vi.waitFor(() => expect(fake.calls('board:sendToBottom')).toEqual([{ cardId: 'c' }]))
  })

  it('folds a column or a lane from anywhere on its header bar', async () => {
    render(<BoardScreen />)
    await screen.findByRole('article', { name: 'Sync timeout' })
    expect(screen.getByRole('button', { name: 'Collapse Done' })).toHaveTextContent('Done 1today')
    expect(screen.getByRole('button', { name: 'Collapse Waiting for me' })).toHaveTextContent(
      'Waiting for me'
    )
  })

  it('moves a card to Focused with one call, and leaves moving the old one out to the Board', async () => {
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Popup window' }))
    openMoveMenu(screen.getByRole('complementary', { name: 'Details of Popup window' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Focused' }))

    await vi.waitFor(() => expect(fake.calls('board:moveCard')).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fake.calls('board:moveCard')).toEqual([
      { cardId: 'd', column: 'in_progress', lane: 'focused' }
    ])
  })

  it('renames a card inline, links a ticket, and shows that my edits win', async () => {
    current.cards[2] = {
      ...current.cards[2],
      locks: { place: false, title: true, label: false, topic: false }
    }
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Sync timeout' }))
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })

    expect(details).toHaveTextContent("Your edits win. The AI and the rules won't rename")
    const time = within(details).getByRole('region', { name: 'Time today · 1h 40m' })
    expect(time).toHaveTextContent('Android Studio1h 00m')
    expect(time).toHaveTextContent('Ghostty40m')

    fireEvent.click(within(details).getByRole('button', { name: 'Rename Sync timeout' }))
    const title = within(details).getByLabelText('Card title')
    fireEvent.change(title, { target: { value: ' Sync times out on iOS ' } })
    fireEvent.submit(title)

    const link = within(details).getByLabelText('Add a link')
    fireEvent.change(link, { target: { value: 'nope' } })
    fireEvent.submit(link)
    expect(within(details).getByRole('alert')).toHaveTextContent('Paste a web link')
    fireEvent.change(link, { target: { value: 'abc-12' } })
    fireEvent.submit(link)

    await vi.waitFor(() => expect(fake.calls('board:linkCard')).toHaveLength(1))
    expect(fake.calls('board:renameCard')).toEqual([
      { cardId: 'c', title: 'Sync times out on iOS' }
    ])
    expect(fake.calls('board:linkCard')).toEqual([{ cardId: 'c', key: 'ticket:ABC-12' }])
  })

  it("folds a conversation's Slack messages into one row that opens to them", async () => {
    const dm = (n: number): string => `https://x.slack.com/archives/G1/p17957875${n}0000`
    const message = (
      n: number,
      author: string,
      text: string
    ): NonNullable<BoardSnapshot['links']>[number] => ({
      key: linkKey.slack(dm(n)),
      title: 'Group DM',
      url: null,
      state: null,
      tone: 'neutral',
      quote: { author, text, ts: at(13, n) },
      pane: null,
      resumable: false
    })
    current.cards[2] = {
      ...current.cards[2],
      links: [linkKey.slack(dm(3)), linkKey.slack(dm(1)), linkKey.pr(PR), linkKey.slack(dm(2))]
    }
    current.links = [
      ...(current.links ?? []),
      message(1, 'Ivan', 'Are we ready?'),
      message(2, 'Dave', 'fine by me'),
      message(3, 'Ivan', 'so we can merge\nafter a rebase')
    ]
    render(<BoardScreen />)
    const reader = await screen.findByRole('article', { name: 'Sync timeout' })
    expect(reader).toHaveTextContent('Group DM')
    expect(reader).not.toHaveTextContent('Are we ready?')
    fireEvent.click(reader)
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    const linked = within(details).getByRole('region', { name: 'Linked' })

    const conversation = within(linked).getByRole('button', { name: 'Group DM · 3 messages' })
    expect(within(linked).queryByText('Ivan: Are we ready?')).toBeNull()
    fireEvent.click(within(linked).getByRole('button', { name: 'Open the newest message' }))
    expect(fake.calls('shell:openExternal')).toEqual([dm(3)])

    fireEvent.click(conversation)
    expect(
      within(linked)
        .getAllByRole('button', { name: /^(Ivan|Dave):/ })
        .map((b) => b.textContent)
    ).toEqual(['Ivan: Are we ready?', 'Dave: fine by me', 'Ivan: so we can merge'])
  })

  it('opens the herdr tab of a linked Claude session that is open now', async () => {
    const session = linkKey.claudeSession('s5')
    current.cards[3] = { ...current.cards[3], links: [linkKey.herdrPane('p1'), session] }
    current.links = [
      ...(current.links ?? []),
      {
        key: session,
        title: 'Analytics PR 512',
        url: null,
        state: null,
        tone: 'neutral',
        quote: null,
        pane: { workspaceId: 'w1', tabId: 't5', tab: 'search', name: null, status: 'idle' },
        resumable: false
      }
    ]
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Popup window' }))
    const details = screen.getByRole('complementary', { name: 'Details of Popup window' })
    const linked = within(details).getByRole('region', { name: 'Linked' })
    expect(linked).toHaveTextContent('Claude · Analytics PR 512in "search"idle')
    // The pane is in the same tab as the session, so only the Claude row shows.
    expect(within(linked).queryByText('herdr "popup"')).toBeNull()

    // Where it is open is part of the button, so clicking it opens the tab too.
    fireEvent.click(within(linked).getByText('in "search"'))
    await vi.waitFor(() => expect(fake.calls('board:openInHerdr')).toEqual([{ key: session }]))
    expect(
      within(linked).getByRole('button', { name: 'Claude · Analytics PR 512 in "search"' })
    ).toBeInTheDocument()
    // A Claude session is open for it, so there is no need for a new one.
    expect(within(details).queryByRole('button', { name: 'New Claude session' })).toBeNull()
  })

  it('resumes a linked Claude session whose pane is closed', async () => {
    const session = linkKey.claudeSession('s6')
    current.cards[2] = { ...current.cards[2], links: [session] }
    current.links = [
      ...(current.links ?? []),
      {
        key: session,
        title: 'Sync fix',
        url: null,
        state: null,
        tone: 'neutral',
        quote: null,
        pane: null,
        resumable: true
      }
    ]
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Sync timeout' }))
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    const linked = within(details).getByRole('region', { name: 'Linked' })
    expect(linked).toHaveTextContent('Claude · Sync fixclosed')

    fireEvent.click(within(linked).getByRole('button', { name: 'Claude · Sync fix' }))
    await vi.waitFor(() => expect(fake.calls('board:openInHerdr')).toEqual([{ key: session }]))
  })

  it("sums up a card's agents and branches, and folds the branches in its details", async () => {
    const agent = (id: string, status: 'working' | null): LinkInfo => ({
      key: linkKey.claudeSession(id),
      title: id,
      url: null,
      state: null,
      tone: 'neutral',
      quote: null,
      pane: status ? { workspaceId: 'w1', tabId: 't1', tab: 'perf', name: null, status } : null,
      resumable: !status
    })
    const agents = [agent('orchestrator', null), agent('impl', 'working')]
    current.cards[2] = {
      ...current.cards[2],
      links: [
        ...agents.map((each) => each.key),
        linkKey.branch('/repo', 'perf/a'),
        linkKey.branch('/repo', 'perf/b')
      ]
    }
    current.links = [...(current.links ?? []), ...agents]
    render(<BoardScreen />)
    const card = await screen.findByRole('article', { name: 'Sync timeout' })
    expect(card).toHaveTextContent('Claude · 2 agents')
    expect(card).not.toHaveTextContent('working')
    expect(card).not.toHaveTextContent('branches')
    expect(within(card).queryByText('perf/a')).toBeNull()

    fireEvent.click(card)
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    const linked = within(details).getByRole('region', { name: 'Linked' })
    expect(linked).toHaveTextContent('Claude · orchestrator')
    expect(within(linked).queryByText('perf/a')).toBeNull()
    fireEvent.click(within(linked).getByRole('button', { name: '2 branches' }))
    expect(within(linked).getByText('perf/a')).toBeInTheDocument()
    expect(within(linked).getByText('perf/b')).toBeInTheDocument()
  })

  it('opens a new Claude session only for a card with no agent open in herdr', async () => {
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('article', { name: 'Popup window' }))
    const popup = screen.getByRole('complementary', { name: 'Details of Popup window' })
    expect(within(popup).queryByRole('button', { name: 'New Claude session' })).toBeNull()

    fireEvent.click(screen.getByRole('article', { name: 'Sync timeout' }))
    const reader = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    fireEvent.click(within(reader).getByRole('button', { name: 'New Claude session' }))

    await vi.waitFor(() =>
      expect(fake.calls('board:openNewClaude')).toEqual([{ cardId: current.cards[2].id }])
    )
  })

  it("shows a card's label and changes it from the details", async () => {
    current.cards[2] = { ...current.cards[2], label: 'support' }
    render(<BoardScreen />)
    const reader = await screen.findByRole('article', { name: 'Sync timeout' })
    expect(reader).toHaveTextContent('Support')

    fireEvent.click(reader)
    const details = screen.getByRole('complementary', { name: 'Details of Sync timeout' })
    fireEvent.pointerDown(
      within(details).getByRole('button', { name: 'Label: Support. Change it' }),
      { button: 0, ctrlKey: false, pointerType: 'mouse' }
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Code review' }))

    await vi.waitFor(() => expect(fake.calls('board:labelCard')).toHaveLength(1))
    expect(fake.calls('board:labelCard')).toEqual([{ cardId: 'c', label: 'code-review' }])
  })

  it('adds a task to Today', async () => {
    render(<BoardScreen />)
    await screen.findByRole('region', { name: 'Today' })
    act(() => requestAddTask())

    const field = screen.getByLabelText('New task')
    fireEvent.change(field, { target: { value: 'Write the release notes' } })
    fireEvent.submit(field)

    expect(fake.calls('board:addCard')).toEqual([
      { title: 'Write the release notes', column: 'today' }
    ])
  })

  it('says when the Board is off, paused, or could not start, and follows pushes', async () => {
    current = boardSnapshot({ settings: { ...current.settings, enabled: false } })
    render(<BoardScreen />)

    fireEvent.click(await screen.findByRole('button', { name: 'Turn it on' }))
    expect(fake.calls('board:setSettings')).toEqual([{ enabled: true }])

    fake.emit(
      'board:snapshot',
      boardSnapshot({
        settings: { ...current.settings, enabled: true, paused: true },
        activity: { state: 'paused', since: at(14, 10) }
      })
    )
    expect(screen.getByRole('status')).toHaveTextContent('Tracking is paused since 14:10')
    expect(screen.getByText('Nothing tracked yet today')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resume tracking' }))
    expect(fake.calls('board:resume')).toHaveLength(1)

    fake.emit(
      'board:snapshot',
      boardSnapshot({ health: { state: 'error', message: "Could not open the Board's database" } })
    )
    expect(screen.getByRole('alert')).toHaveTextContent("Could not open the Board's database")
  })
})

describe('Fresh data', () => {
  it('asks for fresh data when the Board opens and each time Daybreak comes back to the front', async () => {
    render(<BoardScreen />)
    await screen.findByRole('region', { name: 'Today' })
    expect(fake.calls('board:refresh')).toEqual([{ force: false }])

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fake.calls('board:refresh')).toEqual([{ force: false }, { force: false }])
  })

  it('checks everything now with the refresh button, and shows when an input is checking', async () => {
    current = boardSnapshot({
      ...current,
      collectors: [
        input({ id: 'slack', label: 'Slack', mode: 'poll', state: 'polling', busy: true })
      ]
    })
    render(
      <TooltipProvider>
        <BoardTitle />
      </TooltipProvider>
    )

    const button = await screen.findByRole('button', { name: 'Checking for new data' })
    expect(button).toHaveTextContent('Checking…')
    fireEvent.click(button)
    expect(fake.calls('board:refresh')).toEqual([{ force: true }])

    fake.emit('board:snapshot', boardSnapshot({ ...current, collectors: [] }))
    expect(screen.getByRole('button', { name: 'Check for new data now' })).toHaveTextContent(
      'Refresh'
    )
  })

  it('turns the refresh button off while tracking is paused', async () => {
    current = boardSnapshot({ settings: { ...current.settings, paused: true } })
    render(
      <TooltipProvider>
        <BoardTitle />
      </TooltipProvider>
    )

    expect(await screen.findByRole('button', { name: 'Check for new data now' })).toBeDisabled()
  })
})

describe('Board sidebar', () => {
  it('shows what I am on, my time by task and app, and the inputs; the now line keeps counting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    current = {
      ...current,
      timeByLabel: [
        { label: 'development', ms: 100 * 60_000 },
        { label: 'no-card', ms: 20 * 60_000 }
      ],
      collectors: [
        input({ id: 'mac', label: 'App focus' }),
        input({ id: 'git', label: 'Git' }),
        input({
          id: 'slack',
          label: 'Slack',
          mode: 'poll',
          state: 'polling',
          lastPollAt: NOW - 120_000
        }),
        input({ id: 'jira', label: 'Jira', mode: 'poll', state: 'error', message: 'No answer' })
      ]
    }
    render(
      <>
        <BoardSidebar />
        <BoardSidebarFooter />
      </>
    )

    const now = await screen.findByRole('region', { name: 'Now' })
    expect(now).toHaveTextContent('Sync timeout')
    expect(now).toHaveTextContent('For 40 min, since 15:00')
    expect(screen.getByRole('region', { name: 'Time by task' })).toHaveTextContent(
      'Sync timeout1h 40m'
    )
    expect(screen.getByRole('region', { name: 'Time by app' })).toHaveTextContent(
      'Android Studio 1h 00m'
    )
    const labels = screen.getByRole('region', { name: 'Time by label' })
    expect(labels).toHaveTextContent('Development1h 40m')
    expect(labels).toHaveTextContent('Not linked to a task20m')
    const inputs = screen.getByRole('region', { name: 'Inputs' })
    expect(inputs).toHaveTextContent('3 working · 1 error')
    expect(inputs).not.toHaveTextContent('App focus')
    fireEvent.click(within(inputs).getByRole('button', { name: /Inputs/ }))
    expect(inputs).toHaveTextContent('App focus, Gitlive')
    expect(inputs).toHaveTextContent('Slackchecked 2 min ago')
    expect(inputs).toHaveTextContent('Jiraerror')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    })
    expect(now).toHaveTextContent('For 45 min, since 15:00')
    expect(fake.calls('board:getSnapshot')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Pause tracking' }))
    expect(fake.calls('board:pause')).toHaveLength(1)
  })
})

describe('My day', () => {
  it('starts at my first active moment from 07:00, so the night before it is not away time', async () => {
    current = boardSnapshot({
      spans: [
        span('night', { start: at(0), end: at(2), kind: 'away' }),
        span('woke', { start: at(2), end: at(2), label: 'Finder' }),
        span('sleep', { start: at(2), end: at(9), kind: 'away' }),
        span('s1', { start: at(9), end: at(10) }),
        span('break', { start: at(10), end: at(10, 30), kind: 'away' }),
        span('s2', { start: at(10, 30), end: null })
      ]
    })
    render(
      <TooltipProvider>
        <DayRibbon snapshot={current} now={NOW} />
        <BoardSidebar />
      </TooltipProvider>
    )

    expect(await screen.findByText('Away 30m')).toBeInTheDocument()
    expect(screen.getByText('Active 6h 10m')).toBeInTheDocument()
    const day = screen.getByRole('region', { name: 'Your day' })
    expect(day).toHaveTextContent('09:00 to 19:00')
    expect(within(day).getAllByRole('img', { name: /^Away/ })).toHaveLength(1)
  })
})

describe('Putting time on a task from the day', () => {
  beforeEach(() => {
    current.spans.push(span('s4', { start: at(10), end: at(10, 20), label: 'Slack' }))
  })

  it('puts a stretch on a task I pick, or on a new task I name', async () => {
    render(<BoardScreen />)
    const block = await screen.findByRole('button', {
      name: 'Not linked to a task, 10:00 to 10:20. Put it on a task'
    })
    fireEvent.click(block)
    const tasks = screen.getByRole('list', { name: 'Tasks' })
    expect(tasks).not.toHaveTextContent('Crash fix')
    fireEvent.change(screen.getByLabelText('Find a task, or name a new one'), {
      target: { value: 'alice' }
    })
    fireEvent.click(within(tasks).getByRole('button', { name: 'Answer Alice' }))
    expect(fake.calls('board:linkTime')).toEqual([{ spanId: 's4', cardId: 'b' }])

    fireEvent.click(block)
    const find = screen.getByLabelText('Find a task, or name a new one')
    fireEvent.change(find, { target: { value: 'Release notes' } })
    expect(screen.getByRole('list', { name: 'Tasks' })).toHaveTextContent('No task matches')
    fireEvent.keyDown(find, { key: 'Enter' })
    expect(fake.calls('board:linkTime')).toEqual([
      { spanId: 's4', cardId: 'b' },
      { spanId: 's4', title: 'Release notes' }
    ])
  })

  it('takes a stretch that has ended off its task, or makes it away', async () => {
    current.spans.push(span('s6', { start: at(10, 40), end: at(10, 50), cardId: 'b' }))
    render(<BoardScreen />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Answer Alice, 10:40 to 10:50. Put it on a task' })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Take it off its task' }))
    expect(fake.calls('board:unlinkTime')).toEqual([{ spanId: 's6' }])

    fireEvent.click(
      screen.getByRole('button', { name: 'Not linked to a task, 10:00 to 10:20. Put it on a task' })
    )
    // Time on no task has nothing to take off.
    expect(screen.queryByRole('button', { name: 'Take it off its task' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'I was away' }))
    expect(fake.calls('board:markAway')).toEqual([{ spanId: 's4' }])
  })

  it('offers neither for the stretch still going', async () => {
    render(<BoardScreen />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sync timeout, 15:00 to now. Put it on a task' })
    )
    expect(screen.getByLabelText('Find a task, or name a new one')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'I was away' })).toBeNull()
  })

  it('names time on no task in a work app as work', async () => {
    current.spans.push(
      span('s5', {
        start: at(10, 30),
        end: at(10, 40),
        label: 'Slack',
        context: {
          app: { bundleId: 'com.tinyspeck.slackmacgap', name: 'Slack' },
          windowTitle: null,
          herdr: null,
          repo: null,
          chrome: null,
          private: false
        }
      })
    )
    render(<BoardScreen />)
    expect(
      await screen.findByRole('button', {
        name: 'Work, not linked to a task, 10:30 to 10:40. Put it on a task'
      })
    ).toBeInTheDocument()
  })

  it('leaves agent time, and every block on a past day, as they are', () => {
    render(
      <TooltipProvider>
        <DayRibbon snapshot={current} now={NOW} />
      </TooltipProvider>
    )
    expect(screen.queryByRole('button', { name: /Put it on a task/ })).toBeNull()
  })
})

describe('Zooming the day', () => {
  it('zooms in with the scroll wheel to show finer times, and back out', () => {
    current = boardSnapshot({ spans: [span('s1', { start: at(9), end: at(10) })] })
    render(
      <TooltipProvider>
        <DayRibbon snapshot={current} now={NOW} />
      </TooltipProvider>
    )
    const day = screen.getByRole('region', { name: 'Your day' })
    const band = screen.getByTestId('day-band')
    expect(day).toHaveTextContent('09:00 to 19:00')
    expect(within(band).getByText('13')).toBeInTheDocument()

    fireEvent.wheel(band, { deltaY: -600 })

    expect(day).not.toHaveTextContent('09:00 to 19:00')
    expect(within(band).getAllByText(/^\d\d:(10|20|30|40|50)$/).length).toBeGreaterThan(0)

    fireEvent.wheel(band, { deltaY: 5000 })
    expect(day).toHaveTextContent('09:00 to 19:00')

    fireEvent.wheel(band, { deltaY: -600 })
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole day' }))
    expect(day).toHaveTextContent('09:00 to 19:00')

    fireEvent.wheel(band, { deltaY: -600 })
    fireEvent.doubleClick(band)
    expect(screen.queryByRole('button', { name: 'Show the whole day' })).toBeNull()
  })
})

describe('Board settings', () => {
  it('saves only the changed fields, and shows the Chrome token', async () => {
    current = {
      ...current,
      settings: { ...current.settings, chromeToken: 'abc123', ticketPrefixes: ['ABC', 'XYZ'] }
    }
    render(<BoardSettingsSection />)

    fireEvent.click(await screen.findByLabelText('Window titles'))
    fireEvent.change(screen.getByLabelText('Away after'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Watched repos'), {
      target: { value: '~/code/a\n\n ~/code/b ' }
    })
    fireEvent.change(screen.getByLabelText('Slack'), { target: { value: '7' } })
    fireEvent.change(screen.getByLabelText('Journal folder'), { target: { value: ' ~/notes ' } })
    expect(screen.getByLabelText('Ticket prefixes')).toHaveValue('ABC, XYZ')
    fireEvent.change(screen.getByLabelText('Ticket prefixes'), {
      target: { value: 'ABC, xyz  MOB,' }
    })
    fireEvent.change(screen.getByLabelText('Slack groups'), {
      target: { value: 'S012AB3CD, S0B1' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Board settings' }))

    expect(fake.calls('board:setSettings')).toEqual([
      {
        windowTitles: true,
        watchedRepos: ['~/code/a', '~/code/b'],
        journalFolder: '~/notes',
        ticketPrefixes: ['ABC', 'XYZ', 'MOB'],
        slackGroups: ['S012AB3CD', 'S0B1'],
        pollMinutes: { github: 3, slack: 7, jira: 15 },
        awayMinutes: 10
      }
    ])
    expect(screen.getByLabelText('Chrome token')).toHaveValue('abc123')
  })

  it('refuses a bad number or pattern before saving', async () => {
    render(<BoardSettingsSection />)

    fireEvent.change(await screen.findByLabelText('Away after'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Board settings' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Away minutes must be a whole number')

    fireEvent.change(screen.getByLabelText('Away after'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Ignored titles'), { target: { value: '([' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Board settings' }))
    expect(screen.getByRole('alert')).toHaveTextContent('"([" is not a valid pattern')

    fireEvent.change(screen.getByLabelText('Ignored titles'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Ticket prefixes'), { target: { value: 'ABC-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Board settings' }))
    expect(screen.getByRole('alert')).toHaveTextContent('"ABC-1" is not a ticket prefix')

    fireEvent.change(screen.getByLabelText('Ticket prefixes'), { target: { value: 'ABC' } })
    fireEvent.change(screen.getByLabelText('Slack groups'), { target: { value: '@terminal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Board settings' }))
    expect(screen.getByRole('alert')).toHaveTextContent('"@terminal" is not a Slack group id')
    expect(fake.calls('board:setSettings')).toEqual([])
  })
})
