import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boardDay, type BoardEvent, type BoardSnapshot, type CollectorStatus } from '@shared/board'
import {
  PUSH_DEBOUNCE_MS,
  createBoard,
  dayExportPath,
  type Board,
  type BoardDeps,
  type Collector,
  type CollectorContext,
  type EngineFactory
} from '.'
import { BoardStore } from './store'
import { FakeClock, FakeIpc, FakePower } from './testSupport'

const MINUTE = 60_000
const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const TODAY = boardDay(NOON)

const quiet = { info: () => {}, warn: () => {}, error: () => {} }

/** An input the test drives by hand. */
class HandCollector implements Collector {
  readonly id = 'hand'
  readonly label = 'Hand'
  readonly mode = 'push' as const
  ctx?: CollectorContext
  stopped = 0

  start(ctx: CollectorContext): void {
    this.ctx = ctx
  }

  stop(): void {
    this.stopped++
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

const broken: Collector = {
  id: 'broken',
  label: 'Broken',
  mode: 'poll',
  start: () => Promise.reject(new Error('no socket')),
  stop: () => {},
  status: () => {
    throw new Error('never asked')
  }
}

let dir: string
let clock: FakeClock
let ipc: FakeIpc
let power: FakePower
let pushed: BoardSnapshot[]
let batches: BoardEvent[][]
let board: Board | undefined

const recordingEngine: EngineFactory = (ctx) => ({
  handle: (events) => {
    batches.push(events)
    for (const event of events) {
      if (event.kind === 'make-card') {
        ctx.store.createCard(
          { title: String(event.payload) },
          { actor: 'rules', reason: 'Made by the test' }
        )
      }
      if (event.kind === 'new-ask') {
        ctx.store.createCard(
          { title: String(event.payload), isAsk: true },
          { actor: 'claude', reason: 'Someone asked you' }
        )
      }
    }
    ctx.changed()
  },
  focused: () => {},
  hurry: () => {},
  stop: () => {}
})

function makeBoard(overrides: Partial<BoardDeps> = {}): Board {
  board = createBoard({
    ipc,
    push: (snapshot) => pushed.push(snapshot),
    dataDir: join(dir, 'board'),
    power,
    collectors: [],
    engine: recordingEngine,
    clock,
    log: quiet,
    ...overrides
  })
  return board
}

/** Lets the microtask that hands events to the engine run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-board-'))
  clock = new FakeClock(NOON)
  ipc = new FakeIpc()
  power = new FakePower()
  pushed = []
  batches = []
})

afterEach(async () => {
  await board?.stop()
  board = undefined
  await rm(dir, { recursive: true, force: true })
})

describe('board', () => {
  it('registers every board: channel at once and answers a snapshot before it starts', async () => {
    makeBoard()

    expect(ipc.channels().every((c) => c.startsWith('board:'))).toBe(true)
    expect(ipc.channels()).toContain('board:getSnapshot')
    const snapshot = (await ipc.invoke('board:getSnapshot', TODAY)) as BoardSnapshot
    expect(snapshot).toMatchObject({ date: TODAY, health: { state: 'starting' }, cards: [] })
    await expect(ipc.invoke('board:getSnapshot', 'yesterday')).rejects.toThrow()
  })

  it('answers Board events requests, checks their limit, and opens the window through the host', async () => {
    let opens = 0
    makeBoard({ inspector: { open: () => ++opens > 0, active: () => false, push: () => {} } })
    await board?.start()

    expect(await ipc.invoke('board:inspect', { limit: 10 })).toMatchObject({
      events: [],
      trail: []
    })
    await expect(ipc.invoke('board:inspect', { limit: 0 })).rejects.toThrow()
    expect(await ipc.invoke('board:openInspector')).toEqual({ opened: true })
    expect(opens).toBe(1)

    await board?.stop()
    ipc = new FakeIpc()
    makeBoard()
    expect(await ipc.invoke('board:openInspector')).toEqual({ opened: false })
  })

  it('answers the Analytics tab for a range of days, and checks the range', async () => {
    makeBoard()
    expect(await ipc.invoke('board:analytics', { from: TODAY, to: TODAY })).toMatchObject({
      days: [{ day: TODAY, mine: [] }]
    })
    await board?.start()
    expect(await ipc.invoke('board:analytics', { from: TODAY, to: TODAY })).toMatchObject({
      days: [{ day: TODAY, mine: [], costUsd: 0 }],
      at: NOON
    })
    await expect(ipc.invoke('board:analytics', { from: TODAY, to: '2026-11-01' })).rejects.toThrow()
    await expect(ipc.invoke('board:analytics', { from: 'today', to: TODAY })).rejects.toThrow()
  })

  it('stores what collectors emit once, hands new events to the engine in batches, and pushes one snapshot', async () => {
    const hand = new HandCollector()
    await makeBoard({ collectors: [hand] }).start()
    pushed = []

    hand.ctx?.emit({ id: 'e1', source: 'herdr', kind: 'make-card', payload: 'Search', keys: [] })
    hand.ctx?.emit({ id: 'e1', source: 'herdr', kind: 'make-card', payload: 'Search', keys: [] })
    hand.ctx?.emit({ source: 'git', kind: 'branch', payload: {}, keys: ['branch:/r@main'] })
    await settle()

    expect(batches).toHaveLength(1)
    expect(batches[0].map((e) => e.kind)).toEqual(['make-card', 'branch'])
    expect(batches[0][1].ts).toBe(NOON)
    expect(pushed).toEqual([])

    clock.advance(PUSH_DEBOUNCE_MS)
    expect(pushed).toHaveLength(1)
    expect(pushed[0].cards.map((c) => c.title)).toEqual(['Search'])
    expect(pushed[0].collectors).toEqual([hand.status()])
  })

  it('turns power changes into power events, and drops other events while paused', async () => {
    const hand = new HandCollector()
    await makeBoard({ collectors: [hand] }).start()

    clock.advance(MINUTE)
    power.emit('lock-screen')
    await ipc.invoke('board:pause')
    hand.ctx?.emit({ source: 'mac', kind: 'app-focus', payload: {}, keys: [] })
    await settle()

    const kinds = batches.flat().map((e) => `${e.source}:${e.kind}`)
    expect(kinds).toEqual(['power:away', 'power:paused'])
    expect(batches.flat()[0].payload).toEqual({ reason: 'lock' })
    expect(hand.ctx?.activity.state).toBe('paused')
    expect(hand.ctx?.settings().paused).toBe(true)
    expect(pushed.at(-1)?.activity.state).toBe('paused')

    await ipc.invoke('board:resume')
    hand.ctx?.emit({ source: 'mac', kind: 'app-focus', payload: {}, keys: [] })
    await settle()
    expect(batches.flat().at(-1)?.kind).toBe('app-focus')
  })

  it('lets a collector save settings, which listeners see and the store keeps', async () => {
    const hand = new HandCollector()
    await makeBoard({ collectors: [hand] }).start()
    const seen: string[] = []
    hand.ctx?.onSettingsChange((settings) => seen.push(settings.chromeToken))

    hand.ctx?.updateSettings({ chromeToken: 'made-by-an-input' })

    expect(seen).toEqual(['made-by-an-input'])
    expect(hand.ctx?.settings().chromeToken).toBe('made-by-an-input')
    await board?.stop()
    board = undefined
    await makeBoard().start()
    expect(pushed.at(-1)?.settings.chromeToken).toBe('made-by-an-input')
  })

  it('applies my card actions with locks and pushes the new snapshot at once', async () => {
    await makeBoard().start()

    const card = (await ipc.invoke('board:addCard', { title: 'Write the doc' })) as { id: string }
    await ipc.invoke('board:moveCard', {
      cardId: card.id,
      column: 'in_progress',
      lane: 'waiting_others'
    })
    await ipc.invoke('board:renameCard', { cardId: card.id, title: 'Write the design doc' })
    await ipc.invoke('board:linkCard', { cardId: card.id, key: 'ticket:ABC-1' })
    await ipc.invoke('board:labelCard', { cardId: card.id, label: 'docs' })
    const topic = (await ipc.invoke('board:createTopic', {
      name: 'Offline',
      cardId: card.id
    })) as { id: string }

    const last = pushed.at(-1)
    expect(last?.topics).toEqual([
      expect.objectContaining({
        id: topic.id,
        name: 'Offline',
        closedAt: null,
        locks: { name: true, closed: false }
      })
    ])
    expect(last?.cards).toEqual([
      expect.objectContaining({
        title: 'Write the design doc',
        column: 'in_progress',
        lane: 'waiting_others',
        links: ['ticket:ABC-1'],
        label: 'docs',
        topicId: topic.id,
        locks: { place: true, title: true, label: true, topic: true }
      })
    ])
    expect(last?.trail.map((t) => t.text)).toEqual([
      'You added it',
      'You moved it to Waiting on others',
      'You renamed it to "Write the design doc"',
      'You linked ticket:ABC-1',
      'You labelled it Docs',
      'You put it in the topic "Offline"'
    ])
    await expect(
      ipc.invoke('board:labelCard', { cardId: card.id, label: 'gardening' })
    ).rejects.toThrow()

    await ipc.invoke('board:markDone', { cardId: card.id })
    expect(pushed.at(-1)?.cards[0]).toMatchObject({ column: 'done', doneAt: NOON })
    await expect(ipc.invoke('board:markDone', { cardId: 'nope' })).rejects.toThrow(/missing/)
    await expect(
      ipc.invoke('board:moveCard', { cardId: card.id, column: 'later' })
    ).rejects.toThrow()
  })

  it('merges a card into another: its links and history move, and it is gone', async () => {
    const started = makeBoard()
    await started.start()
    const kept = started.actions.addCard({ title: 'Review the PRs' })
    const gone = started.actions.addCard({ title: 'Review PR #2' })
    started.actions.linkCard({ cardId: kept.id, key: 'ticket:ABC-1' })
    started.actions.linkCard({ cardId: gone.id, key: 'ticket:ABC-2' })
    started.actions.labelCard({ cardId: gone.id, label: 'code-review' })

    started.actions.mergeCard({ cardId: gone.id, intoId: kept.id })

    const cards = pushed.at(-1)?.cards ?? []
    expect(cards.map((card) => card.id)).toEqual([kept.id])
    expect(cards[0]).toMatchObject({
      title: 'Review the PRs',
      links: ['ticket:ABC-1', 'ticket:ABC-2'],
      label: 'code-review'
    })
    expect(pushed.at(-1)?.trail.map((t) => t.text)).toContain('You merged "Review PR #2" into it')
    expect(() => started.actions.mergeCard({ cardId: gone.id, intoId: kept.id })).toThrow(/missing/)
  })

  it('takes a stretch of my time off its card, or makes it away, and logs it for replays', async () => {
    const seed = BoardStore.open(join(dir, 'board'), () => NOON)
    const card = seed.createCard({ title: 'Postmortem' }, { actor: 'rules', reason: 'A rule' })
    const span = (start: number, end: number | null, cardId: string | null): string =>
      seed.insertSpan({ start, end, kind: 'me', label: 'Screen Sharing', cardId }).id
    const shared = span(NOON - 30 * MINUTE, NOON - 20 * MINUTE, card.id)
    const film = span(NOON - 20 * MINUTE, NOON - 10 * MINUTE, card.id)
    const open = span(NOON - 10 * MINUTE, null, null)
    seed.close()
    const started = makeBoard()
    await started.start()

    started.actions.unlinkTime({ spanId: shared })
    started.actions.markAway({ spanId: film })

    const spans = pushed.at(-1)?.spans ?? []
    expect(spans.find((each) => each.id === shared)).toMatchObject({ kind: 'me', cardId: null })
    expect(spans.find((each) => each.id === film)).toMatchObject({ kind: 'away', cardId: null })
    expect(pushed.at(-1)?.trail.map((t) => t.text)).toEqual(
      expect.arrayContaining([
        'You took the time 11:30–11:40 off it',
        'You said 11:40–11:50 was away'
      ])
    )
    // The time still going gets a card again on each switch, so a change would not hold.
    expect(() => started.actions.markAway({ spanId: open })).toThrow(/still going/)
    expect(() => started.actions.unlinkTime({ spanId: shared })).toThrow(/on no card/)

    await started.stop()
    const log = BoardStore.open(join(dir, 'board'), () => NOON)
    expect(log.decisionsBetween(0, NOON + 1).map((d) => [d.cardId, d.change.op])).toEqual([
      [card.id, 'unlink'],
      ['', 'away']
    ])
    expect(log.isKeptOff(shared)).toBe(true)
    log.close()
  })

  it('keeps or dismisses a new ask', async () => {
    const hand = new HandCollector()
    const started = makeBoard({ collectors: [hand] })
    await started.start()
    hand.ctx?.emit({ source: 'slack', kind: 'new-ask', payload: 'Keep me', keys: [] })
    hand.ctx?.emit({ source: 'slack', kind: 'new-ask', payload: 'Drop me', keys: [] })
    await settle()
    const [keep, drop] = started.snapshot(TODAY).cards

    expect([keep.isAsk, drop.isAsk]).toEqual([true, true])
    await ipc.invoke('board:keepAsk', { cardId: keep.id })
    await ipc.invoke('board:dismissAsk', { cardId: drop.id })

    expect(started.snapshot(TODAY).cards).toEqual([
      expect.objectContaining({ title: 'Keep me', isAsk: false })
    ])
  })

  it('shows a collector that fails to start as an error, and still runs the others', async () => {
    const hand = new HandCollector()
    await makeBoard({ collectors: [broken, hand] }).start()

    const snapshot = board?.snapshot(TODAY)
    expect(snapshot?.health.state).toBe('ok')
    expect(snapshot?.collectors).toEqual([
      expect.objectContaining({ id: 'broken', state: 'error', message: 'no socket' }),
      expect.objectContaining({ id: 'hand', state: 'live' })
    ])
    expect(hand.ctx).toBeDefined()
  })

  it('does not throw when the database cannot open, and says why', async () => {
    const file = join(dir, 'not-a-folder')
    await writeFile(file, 'x')
    const started = makeBoard({ dataDir: file })

    await expect(started.start()).resolves.toBeUndefined()

    expect(started.snapshot(TODAY).health).toMatchObject({ state: 'error' })
    expect(pushed.at(-1)?.health.state).toBe('error')
    await expect(ipc.invoke('board:addCard', { title: 'x' })).rejects.toThrow(/not running/)
  })

  it('stops its inputs when turned off and starts them again when turned on', async () => {
    const hand = new HandCollector()
    await makeBoard({ collectors: [hand] }).start()

    await ipc.invoke('board:setSettings', { enabled: false })
    expect(hand.stopped).toBe(1)
    expect(board?.snapshot(TODAY)).toMatchObject({
      health: { state: 'off' },
      collectors: [expect.objectContaining({ state: 'off' })]
    })

    await ipc.invoke('board:setSettings', { enabled: true })
    await settle()
    expect(board?.snapshot(TODAY).health.state).toBe('ok')
    expect(board?.snapshot(TODAY).collectors[0].state).toBe('live')
    await expect(ipc.invoke('board:setSettings', { awayMinutes: -1 })).rejects.toThrow()
  })

  it('shows an error, not an unhandled rejection, when turning it on fails', async () => {
    let makes = 0
    const engine: EngineFactory = (ctx) => {
      makes++
      if (makes > 1) throw new Error('The engine broke')
      return recordingEngine(ctx)
    }
    await makeBoard({ engine }).start()
    await ipc.invoke('board:setSettings', { enabled: false })

    await ipc.invoke('board:setSettings', { enabled: true })
    await settle()

    expect(board?.snapshot(TODAY).health).toEqual({ state: 'error', message: 'The engine broke' })
    expect(pushed.at(-1)?.health.state).toBe('error')
  })

  it('writes the day file on start and on stop, and stops every timer', async () => {
    const hand = new HandCollector()
    const started = makeBoard({ collectors: [hand] })
    await started.start()
    started.actions.addCard({ title: 'Saved on quit' })

    await started.stop()

    expect(hand.stopped).toBe(1)
    expect(clock.pending).toBe(0)
    const day = JSON.parse(await readFile(dayExportPath(join(dir, 'board'), TODAY), 'utf8'))
    expect(day.cards.map((c: { title: string }) => c.title)).toEqual(['Saved on quit'])
  })

  describe('refresh', () => {
    /** A polled input that records what it was asked, and checks when it is old enough. */
    class PolledCollector extends HandCollector {
      readonly asked: number[] = []
      constructor(private readonly lastCheckAgoMs: number) {
        super()
      }
      checkNow(minAgeMs: number): boolean {
        this.asked.push(minAgeMs)
        return this.lastCheckAgoMs >= minAgeMs
      }
    }

    const hurryingEngine =
      (hurried: number[]): EngineFactory =>
      (ctx) => ({
        ...recordingEngine(ctx),
        hurry: (untilMs) => hurried.push(untilMs)
      })

    it('asks the polled inputs over IPC, with the 2 min floor unless forced, and hurries Claude when one checks', async () => {
      const fresh = new PolledCollector(1 * MINUTE)
      const stale = new PolledCollector(5 * MINUTE)
      const hurried: number[] = []
      const started = makeBoard({
        collectors: [new HandCollector(), fresh, stale],
        engine: hurryingEngine(hurried)
      })
      await started.start()

      await ipc.invoke('board:refresh', { force: false })
      expect(fresh.asked).toEqual([2 * MINUTE])
      expect(stale.asked).toEqual([2 * MINUTE])
      expect(hurried).toEqual([NOON + 5 * MINUTE])

      await ipc.invoke('board:refresh', { force: true })
      expect(fresh.asked.at(-1)).toBe(0)
      expect(hurried).toHaveLength(2)
    })

    it('does not hurry Claude when every input checked recently', async () => {
      const fresh = new PolledCollector(1 * MINUTE)
      const hurried: number[] = []
      const started = makeBoard({ collectors: [fresh], engine: hurryingEngine(hurried) })
      await started.start()

      started.actions.refresh(false)

      expect(fresh.asked).toEqual([2 * MINUTE])
      expect(hurried).toEqual([])
    })

    it('does nothing while tracking is paused', async () => {
      const stale = new PolledCollector(5 * MINUTE)
      const started = makeBoard({ collectors: [stale] })
      await started.start()
      started.actions.setSettings({ paused: true })

      started.actions.refresh(true)

      expect(stale.asked).toEqual([])
    })

    it('rejects a refresh request without force', async () => {
      makeBoard()
      await expect(ipc.invoke('board:refresh', {})).rejects.toThrow()
    })
  })
})
