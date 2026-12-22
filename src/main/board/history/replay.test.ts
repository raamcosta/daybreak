import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { linkKey, type BoardSnapshot, type Card } from '@shared/board'
import {
  CHROME,
  GHOSTTY,
  MINUTE,
  REPO,
  SLACK_APP,
  agentStatus,
  appFocus,
  chromeTab,
  fakeClaude,
  githubPr,
  harness,
  herdrFocus,
  pane,
  slackMessage,
  time,
  type Harness
} from '../engine/testHarness'
import { BoardStore } from '../store'

let h: Harness | undefined
let claudeDir: string | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
  if (claudeDir) await rm(claudeDir, { recursive: true, force: true })
  claudeDir = undefined
})

const DAY = '2026-11-26'
const NEXT = '2026-11-27'
const THREAD = 'https://example.slack.com/archives/C1/p1764150000000100'

const shape = (cards: Card[]): unknown[] =>
  cards
    .map((card) => ({
      id: card.id,
      title: card.title,
      column: card.column,
      lane: card.lane,
      label: card.label,
      links: [...card.links].sort(),
      isAsk: card.isAsk
    }))
    .sort((a, b) => a.id.localeCompare(b.id))

/** A day with rule cards, a PR, an agent, and some moves of mine. */
async function liveDay(board: Harness): Promise<BoardSnapshot> {
  const fix = pane({ branch: 'fix/hide-popup-window' })
  await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(fix))
  await board.at(time(9, 5))
  await board.at(time(9, 6), githubPr())
  await board.at(
    time(9, 7),
    agentStatus(pane({ paneId: 'p2', tabId: 't2', branch: 'feat/other' }), 'working')
  )
  await board.at(time(9, 20), appFocus(CHROME), chromeTab('https://example.com/docs', 'Docs'))
  await board.at(time(9, 30), appFocus(SLACK_APP))
  const mine = board.board.actions.addCard({ title: 'Write the plan', column: 'today' })
  const fixCard = board
    .snapshot()
    .cards.find((card) => card.links.includes(linkKey.branch(REPO, 'fix/hide-popup-window')))
  if (!fixCard) throw new Error('No card for the branch')
  board.board.actions.renameCard({ cardId: fixCard.id, title: 'Hide the popup window' })
  board.board.actions.labelCard({ cardId: fixCard.id, label: 'development' })
  await board.at(time(10, 0))
  board.board.actions.moveCard({ cardId: mine.id, column: 'in_progress', lane: 'parked' })
  await board.at(time(11, 0), appFocus(GHOSTTY), herdrFocus(fix))
  await board.at(time(12, 0), githubPr({ state: 'merged' }))
  await board.at(time(23, 59, 59) + 999)
  const live = board.snapshot()
  await board.at(time(9, 0, 0, 27))
  return live
}

describe('putting time on a task by hand', () => {
  const slackSpan = (board: Harness, day?: number): { id: string; cardId: string | null } => {
    const found = board
      .snapshot(day)
      .spans.find((span) => span.kind === 'me' && span.label.startsWith('Slack'))
    if (!found) throw new Error('No Slack time')
    return found
  }

  it('moves a stretch onto a task or a new one, and a replay of the day does it again', async () => {
    h = await harness({ start: time(8, 59) })
    await h.at(time(9, 0), appFocus(SLACK_APP))
    await h.at(time(9, 20), appFocus(CHROME), chromeTab('https://example.com/docs', 'Docs'))
    const plan = h.board.actions.addCard({ title: 'Write the plan', column: 'today' })
    const slack = slackSpan(h)
    expect(slack.cardId).toBeNull()

    h.board.actions.linkTime({ spanId: slack.id, cardId: plan.id })
    expect(slackSpan(h).cardId).toBe(plan.id)
    expect(h.trail('Write the plan')).toContain('You put the time 09:00–09:20 on it')

    h.board.actions.linkTime({ spanId: slack.id, title: 'Answer the release thread' })
    const made = h.card('Answer the release thread')
    expect(slackSpan(h).cardId).toBe(made.id)

    await h.at(time(9, 0, 0, 27))
    expect(() => h?.board.actions.linkTime({ spanId: slack.id, cardId: plan.id })).toThrow(/today/)
    const past = await h.board.pastDay({ date: DAY, mode: 'replay' })
    const replayed = past.record?.spans.find((span) => span.label.startsWith('Slack'))
    expect(replayed?.cardId).toBe(made.id)
  })
})

describe("replaying a past day with today's rules", () => {
  it('makes the same board as the live day, with the same card ids', async () => {
    h = await harness({ start: time(8, 59) })
    const live = await liveDay(h)

    const past = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(past).toMatchObject({ date: DAY, mode: 'replay', canReplay: true, skipped: [] })
    expect(shape(past.record?.cards ?? [])).toEqual(shape(live.cards))
    expect(live.cards.some((card) => card.id.startsWith('r-'))).toBe(true)
    const byCard = (snapshot: { timeByCard: { cardId: string | null; ms: number }[] }): unknown =>
      [...snapshot.timeByCard].sort((a, b) => String(a.cardId).localeCompare(String(b.cardId)))
    expect(byCard(past.record ?? { timeByCard: [] })).toEqual(byCard(live))
  })

  it('gives the same answer every time, and keeps finished days', async () => {
    h = await harness({ start: time(8, 59) })
    await liveDay(h)
    await h.at(time(10, 0, 0, 28))

    const next = await h.board.pastDay({ date: NEXT, mode: 'replay' })
    const first = await h.board.pastDay({ date: DAY, mode: 'replay' })
    const again = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(again.record).toBe(first.record)
    expect(shape(first.record?.cards ?? [])).toEqual(
      shape((await h.board.pastDay({ date: DAY, mode: 'replay' })).record?.cards ?? [])
    )
    // A card left open carries on into the next day.
    const parked = next.record?.cards.find((card) => card.title === 'Write the plan')
    expect(parked).toMatchObject({ lane: 'parked', fromYesterday: true })
  })

  it('shows the board at a time of the day', async () => {
    h = await harness({ start: time(8, 59) })
    await liveDay(h)

    const morning = await h.board.pastDay({ date: DAY, mode: 'replay', at: time(9, 10) })
    const evening = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(morning.record?.cards.map((card) => card.title)).not.toContain('Write the plan')
    expect(evening.record?.cards.map((card) => card.title)).toContain('Write the plan')
    expect(morning.record?.at).toBe(time(9, 10))
  })

  it('holds Focused through a break in input, as the live board did', async () => {
    h = await harness({ start: time(8, 59) })
    const fix = pane({ branch: 'fix/hide-popup-window' })
    await h.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(fix))
    await h.at(time(9, 5))
    await h.at(time(9, 30), appFocus(SLACK_APP))
    h.power.idleSeconds = 90
    await h.at(time(9, 34))
    const focused = (cards: Card[]): string[] =>
      cards.filter((card) => card.lane === 'focused').map((card) => card.id)
    const held = focused(h.snapshot().cards)
    expect(held).toHaveLength(1)
    h.power.idleSeconds = 0
    await h.at(time(9, 34, 20))
    expect(focused(h.snapshot().cards)).toEqual([])
    await h.at(time(23, 59, 59) + 999)
    await h.at(time(9, 0, 0, 27))

    const during = await h.board.pastDay({ date: DAY, mode: 'replay', at: time(9, 34) })
    const after = await h.board.pastDay({ date: DAY, mode: 'replay', at: time(9, 35) })

    expect(focused(during.record?.cards ?? [])).toEqual(held)
    expect(focused(after.record?.cards ?? [])).toEqual([])
  })

  it('never asks Claude, but applies what Claude decided that day', async () => {
    claudeDir = await mkdtemp(join(tmpdir(), 'daybreak-replay-'))
    const ask = JSON.stringify({
      changes: [
        {
          op: 'create',
          title: 'Look at the red iOS job',
          column: 'today',
          isAsk: true,
          links: [linkKey.slack(THREAD)],
          reason: 'Alice asked you why the iOS job is red'
        }
      ]
    })
    const claude = await fakeClaude(claudeDir, [ask])
    h = await harness({ start: time(9, 0), claude: { routesPath: claude.routesPath } })
    await h.at(time(9, 0), appFocus(SLACK_APP))
    await h.at(time(9, 1), slackMessage())
    await h.at(time(9, 3))
    await vi.waitFor(async () => expect(await claude.prompts()).toHaveLength(1), { timeout: 5000 })
    await vi.waitFor(() => expect(h?.snapshot().reasoner?.ok).toBe(true), { timeout: 5000 })
    const live = h.card('Look at the red iOS job')
    await h.at(time(9, 0, 0, 27))

    const past = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(await claude.prompts()).toHaveLength(1)
    expect(past.record?.cards.find((card) => card.id === live.id)).toMatchObject({
      title: 'Look at the red iOS job',
      isAsk: true
    })
    expect(past.record?.trail.some((entry) => entry.actor === 'claude')).toBe(true)
  })

  it('reports a decision it could not place, and does not put it on another card', async () => {
    h = await harness({ start: time(8, 59) })
    const live = await liveDay(h)
    const writer = BoardStore.open(join(h.dir, 'board'), () => time(9, 0, 0, 27))
    writer.recordDecision({
      ts: time(15),
      actor: 'you',
      cardId: 'gone',
      links: [linkKey.ticket('ABC-404')],
      change: { op: 'done' }
    })
    writer.close()

    const past = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(past.skipped).toEqual([
      { ts: time(15), actor: 'you', op: 'done', cardId: 'gone', why: 'No card has its id or links' }
    ])
    expect(shape(past.record?.cards ?? [])).toEqual(shape(live.cards))
  })

  it("can't replay today, nor a day before the first kept event; shows the saved board as it was", async () => {
    h = await harness({ start: time(8, 59) })
    const live = await liveDay(h)

    expect(await h.board.pastDay({ date: NEXT, mode: 'replay' })).toMatchObject({
      record: null,
      canReplay: false,
      message: 'Today is the live board'
    })
    expect(await h.board.pastDay({ date: '2026-11-20', mode: 'replay' })).toMatchObject({
      record: null,
      canReplay: false
    })
    const saved = await h.board.pastDay({ date: DAY, mode: 'saved' })
    expect(saved).toMatchObject({ hasSaved: true, canReplay: true, skipped: [] })
    expect(shape(saved.record?.cards ?? [])).toEqual(shape(live.cards))
    expect(await h.board.pastDay({ date: '2026-11-20', mode: 'saved' })).toMatchObject({
      record: null,
      hasSaved: false,
      message: 'Nothing was saved that day'
    })
  })
})

describe('where a replay starts', () => {
  it("starts a week's run from the board saved just before its Monday", async () => {
    h = await harness({ start: time(8, 59) })
    await liveDay(h)
    await h.at(time(9, 0, 0, 30), appFocus(GHOSTTY), herdrFocus(pane({ branch: 'fix/monday' })))
    await h.at(time(10, 0, 0, 30))
    const thursdaySaved = (await h.board.pastDay({ date: DAY, mode: 'saved' })).record
    const open = thursdaySaved?.cards.find((card) => card.title === 'Write the plan')
    if (!thursdaySaved || !open) throw new Error('Nothing saved on Thursday')
    const writer = BoardStore.open(join(h.dir, 'board'), () => h?.clock.now() ?? 0)
    writer.saveDayRecord({
      ...thursdaySaved,
      date: '2026-11-29',
      cards: [{ ...open, id: 'seeded', title: 'Only in the saved board' }]
    })
    writer.close()
    await h.restart(time(9, 0, 0, 31) + 24 * 60 * MINUTE)

    const monday = await h.board.pastDay({ date: '2026-11-30', mode: 'replay' })
    const thursday = await h.board.pastDay({ date: DAY, mode: 'replay' })

    expect(monday.record?.cards.map((card) => card.title)).toContain('Only in the saved board')
    expect(monday.record?.cards.map((card) => card.title)).not.toContain('Write the plan')
    expect(thursday.record?.cards.map((card) => card.title)).toContain('Write the plan')
    expect(thursday.record?.cards.map((card) => card.title)).not.toContain(
      'Only in the saved board'
    )
  })
})

describe('the replay clock', () => {
  it('is quick over a long quiet stretch', async () => {
    h = await harness({ start: time(9) })
    await h.at(time(9), appFocus(GHOSTTY))
    await h.restart(time(9, 0, 0, 27) + 20 * 24 * 60 * MINUTE)
    const started = Date.now()
    const past = await h.board.pastDay({ date: '2026-12-10', mode: 'replay' })
    expect(past.canReplay).toBe(true)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
