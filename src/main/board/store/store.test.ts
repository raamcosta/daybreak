import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BoardSettingsPatch,
  DEFAULT_BOARD_SETTINGS,
  ReasonerRun,
  linkKey,
  type BoardEvent,
  type ClaudeRunRecord
} from '@shared/board'
import { BoardStore, DB_FILE, EVENT_RETENTION_DAYS, MIGRATIONS, dayExportPath, exportDay } from '.'
import { PLACE_HOLD_MS } from './store'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const TODAY = '2026-11-26'

let dir: string
let now: number
let store: BoardStore

const open = (): BoardStore => BoardStore.open(dir, () => now)
const rules = { actor: 'rules' as const, reason: 'A rule' }
const claude = { actor: 'claude' as const, reason: 'Claude thinks so' }
const you = { actor: 'you' as const, reason: 'You did it' }

function event(id: string, ts: number, keys: string[] = []): BoardEvent {
  return { id, source: 'herdr', kind: 'agent-status', ts, payload: { status: 'working' }, keys }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-board-store-'))
  now = NOON
  store = open()
})

afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('board store: events', () => {
  it('stores each event once by id, and finds them by time and by key', () => {
    const ticket = linkKey.ticket('ABC-1')

    expect(
      store.appendEvents([event('a', NOON - 2 * MINUTE, [ticket]), event('b', NOON)])
    ).toHaveLength(2)
    const again = store.appendEvents([
      event('a', NOON - 2 * MINUTE, [ticket]),
      event('c', NOON + 1)
    ])

    expect(again.map((e) => e.id)).toEqual(['c'])
    expect(store.eventsSince(NOON).map((e) => e.id)).toEqual(['b', 'c'])
    expect(store.eventsWithKey(ticket)).toEqual([event('a', NOON - 2 * MINUTE, [ticket])])
  })

  it('finds the newest events: per key, per source and kind, and the latest stretch', () => {
    const ticket = linkKey.ticket('ABC-1')
    const jira = (id: string, ts: number): BoardEvent => ({
      id,
      source: 'jira',
      kind: 'issue',
      ts,
      payload: {},
      keys: [ticket]
    })
    store.appendEvents([
      jira('j1', NOON - 3 * MINUTE),
      event('h1', NOON - 2 * MINUTE, [ticket]),
      jira('j2', NOON - MINUTE),
      event('h2', NOON)
    ])

    expect(store.latestEventWithKey(ticket, { source: 'jira', kinds: ['issue'] })?.id).toBe('j2')
    expect(
      store.latestEventWithKey(ticket, { source: 'herdr', kinds: ['agent-status', 'focus'] })?.id
    ).toBe('h1')
    expect(store.latestEventWithKey(ticket, { source: 'slack', kinds: ['message'] })).toBeNull()
    expect(store.latestEvent('jira', 'issue', 0)?.id).toBe('j2')
    expect(store.latestEvent('jira', 'issue', NOON)).toBeNull()
    expect(store.latestEventsSince(0, 2).map((e) => e.id)).toEqual(['j2', 'h2'])
  })

  it('rejects an event that breaks the contract', () => {
    expect(() => store.appendEvents([{ ...event('x', NOON), source: 'fax' } as never])).toThrow()
    expect(store.eventsSince(0)).toEqual([])
  })

  it('removes events and decisions older than six months, and keeps cards, spans and day boards', () => {
    const old = NOON - (EVENT_RETENTION_DAYS + 1) * DAY
    const kept = NOON - (EVENT_RETENTION_DAYS - 1) * DAY
    store.appendEvents([event('old', old, ['ticket:ABC-1']), event('new', kept)])
    store.insertSpan({ start: old - DAY, end: old - DAY + MINUTE, kind: 'me', label: 'Old' })
    const decision = {
      actor: 'you' as const,
      cardId: 'c',
      links: [],
      change: { op: 'keep' as const }
    }
    store.recordDecision({ ...decision, ts: old })
    store.recordDecision({ ...decision, ts: kept })
    const record = {
      date: '2026-01-01',
      at: old,
      cards: [],
      topics: [],
      trail: [],
      spans: [],
      timeByCard: [],
      timeByApp: [],
      timeByLabel: []
    }
    store.saveDayRecord(record)

    expect(EVENT_RETENTION_DAYS).toBeGreaterThanOrEqual(182)
    expect(store.cleanup()).toBe(1)
    expect(store.eventsSince(0).map((e) => e.id)).toEqual(['new'])
    expect(store.eventsWithKey('ticket:ABC-1')).toEqual([])
    expect(store.spansBetween(0, NOON)).toHaveLength(1)
    expect(store.decisionsBetween(0, NOON).map((each) => each.ts)).toEqual([kept])
    expect(store.dayRecord('2026-01-01')).toEqual(record)
    expect(store.recordedDays()).toEqual(['2026-01-01'])
  })
})

describe('board store: Claude use', () => {
  const run = (
    at: number,
    kind: string,
    extra: Partial<ClaudeRunRecord> = {}
  ): ClaudeRunRecord => ({
    at,
    kind,
    model: kind === 'reasoner' ? 'sonnet' : 'haiku',
    durationMs: 10_000,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 1000,
    cacheWriteTokens: 200,
    costUsd: 0.01,
    status: 'ok',
    ...extra
  })

  it('sums the runs per day and kind, and lists a day newest first', () => {
    store.recordClaudeRun(run(NOON - DAY, 'slack'))
    store.recordClaudeRun(run(NOON, 'slack'))
    store.recordClaudeRun(run(NOON + MINUTE, 'slack', { costUsd: null, status: 'failed' }))
    store.recordClaudeRun(run(NOON + 2 * MINUTE, 'reasoner', { costUsd: 0.05 }))

    expect(store.claudeUse('2026-11-25', TODAY)).toEqual([
      expect.objectContaining({ day: '2026-11-25', kind: 'slack', runs: 1 }),
      {
        day: TODAY,
        kind: 'slack',
        runs: 2,
        inputTokens: 200,
        outputTokens: 100,
        cacheReadTokens: 2000,
        cacheWriteTokens: 400,
        costUsd: 0.01
      },
      expect.objectContaining({ day: TODAY, kind: 'reasoner', runs: 1, costUsd: 0.05 })
    ])
    const { start, end } = { start: NOON - 12 * 60 * MINUTE, end: NOON + 12 * 60 * MINUTE }
    expect(store.claudeRuns(start, end).map((each) => [each.kind, each.status])).toEqual([
      ['reasoner', 'ok'],
      ['slack', 'failed'],
      ['slack', 'ok']
    ])
  })

  it('keeps runs as long as events', () => {
    store.recordClaudeRun(run(NOON - (EVENT_RETENTION_DAYS + 1) * DAY, 'jira'))
    store.recordClaudeRun(run(NOON - 89 * DAY, 'jira'))
    store.cleanup()
    expect(store.claudeRuns(0, NOON).map((each) => each.at)).toEqual([NOON - 89 * DAY])
  })
})

describe('board store: spans', () => {
  it('lists the spans that overlap a day, open ones included, and updates them', () => {
    const lastNight = store.insertSpan({
      start: NOON - 13 * 60 * MINUTE,
      end: NOON - 11 * 60 * MINUTE,
      kind: 'away',
      label: 'Away'
    })
    const yesterday = store.insertSpan({
      start: NOON - DAY,
      end: NOON - DAY + MINUTE,
      kind: 'me',
      label: 'Yesterday'
    })
    const open = store.insertSpan({
      start: NOON,
      kind: 'me',
      context: { app: { bundleId: 'com.mitchellh.ghostty', name: 'Ghostty' } },
      label: 'Ghostty'
    })

    expect(store.spansForDay(TODAY).map((s) => s.id)).toEqual([lastNight.id, open.id])
    expect(store.openSpans().map((s) => s.id)).toEqual([open.id])
    expect(store.getSpan(open.id)?.context).toMatchObject({
      app: { name: 'Ghostty' },
      private: false
    })

    store.closeSpan(open.id, NOON + 5 * MINUTE)
    store.updateSpan(yesterday.id, { cardId: 'card-1', label: 'Linked' })

    expect(store.openSpans()).toEqual([])
    expect(store.getSpan(open.id)?.end).toBe(NOON + 5 * MINUTE)
    expect(store.getSpan(yesterday.id)).toMatchObject({ cardId: 'card-1', label: 'Linked' })
    expect(store.updateSpan('nope', { label: 'x' })).toBeNull()
  })
})

describe('board store: cards', () => {
  it('round-trips a card with its links, place and trail', () => {
    const card = store.createCard(
      {
        title: ' Sync timeout ',
        column: 'in_progress',
        links: [linkKey.ticket('ABC-101'), linkKey.herdrPane('p1')]
      },
      { ...rules, eventIds: ['e1'] }
    )

    expect(card).toMatchObject({
      title: 'Sync timeout',
      column: 'in_progress',
      lane: 'waiting_me',
      links: ['ticket:ABC-101', 'herdr-pane:p1'],
      isAsk: false,
      fromYesterday: false,
      locks: { place: false, title: false }
    })
    const reopened = open()
    expect(reopened.getCard(card.id)).toEqual(card)
    reopened.close()
    expect(store.cardsWithKey('herdr-pane:p1').map((c) => c.id)).toEqual([card.id])
    expect(store.trailFor([card.id])).toEqual([
      { cardId: card.id, ts: NOON, actor: 'rules', text: 'A rule', eventIds: ['e1'] }
    ])
  })

  it('puts a card I send to the bottom last, and keeps that order after a restart', () => {
    now = NOON
    const a = store.createCard({ title: 'A' }, rules)
    now += MINUTE
    store.createCard({ title: 'B' }, rules)
    now += MINUTE
    store.sendToBottom(a.id, you)
    now += MINUTE
    store.createCard({ title: 'C' }, rules)
    const titles = (from: BoardStore): string[] => from.cardsForDay(TODAY).map((card) => card.title)

    expect(titles(store)).toEqual(['B', 'A', 'C'])
    store.sendToBottom(a.id, you)
    expect(titles(store)).toEqual(['B', 'C', 'A'])
    const reopened = open()
    expect(titles(reopened)).toEqual(['B', 'C', 'A'])
    reopened.close()
  })

  it('puts a card I drop at an exact spot there, in its own place or another, after a restart too', () => {
    now = NOON
    const a = store.createCard({ title: 'A' }, rules)
    const b = store.createCard({ title: 'B' }, rules)
    const c = store.createCard({ title: 'C' }, rules)
    const d = store.createCard({ title: 'D', column: 'in_progress', lane: 'waiting_me' }, rules)
    const titles = (from: BoardStore): string[] =>
      from
        .cardsForDay(TODAY)
        .filter((card) => card.column === 'today')
        .map((card) => card.title)

    expect(store.placeCard(c.id, 'today', null, b.id, you).ok).toBe(true)
    expect(titles(store)).toEqual(['A', 'C', 'B'])
    store.placeCard(a.id, 'today', null, null, you)
    expect(titles(store)).toEqual(['C', 'B', 'A'])
    store.placeCard(d.id, 'today', null, b.id, you)
    expect(titles(store)).toEqual(['C', 'D', 'B', 'A'])
    expect(store.getCard(d.id)).toMatchObject({ column: 'today', lane: null })
    store.placeCard(a.id, 'today', null, c.id, you)
    expect(titles(store)).toEqual(['A', 'C', 'D', 'B'])
    const reopened = open()
    expect(titles(reopened)).toEqual(['A', 'C', 'D', 'B'])
    reopened.close()
  })

  it('remembers a card whose home is Ongoing while it passes through Focused, until it goes elsewhere', () => {
    now = NOON
    const card = store.createCard({ title: 'Board', column: 'in_progress', lane: 'ongoing' }, you)
    expect(card).toMatchObject({ ongoing: true, locks: { place: false } })
    store.moveCard(card.id, 'in_progress', 'focused', rules)
    expect(store.getCard(card.id)?.ongoing).toBe(true)
    store.moveCard(card.id, 'in_progress', 'waiting_me', you)
    expect(store.getCard(card.id)).toMatchObject({ ongoing: false, locks: { place: true } })
    store.moveCard(card.id, 'in_progress', 'parked', you)
    expect(store.getCard(card.id)).toMatchObject({ ongoing: false, locks: { place: false } })
  })

  it('shows open cards and cards done that day, and marks older open cards "from yesterday"', () => {
    now = NOON - DAY
    store.createCard({ title: 'Old' }, rules)
    const doneYesterday = store.createCard({ title: 'Done yesterday' }, rules)
    store.markDone(doneYesterday.id, rules)
    now = NOON
    const fresh = store.createCard({ title: 'Fresh' }, rules)
    store.markDone(fresh.id, rules)

    const cards = store.cardsForDay(TODAY)

    expect(cards.map((c) => [c.title, c.fromYesterday])).toEqual([
      ['Old', true],
      ['Fresh', false]
    ])
    expect(cards[1]).toMatchObject({ column: 'done', lane: null, doneAt: NOON })
  })

  it('lists done and dismissed cards, the most recently closed first, up to a limit', () => {
    now = NOON - DAY
    const old = store.createCard({ title: 'Done long ago' }, rules)
    store.markDone(old.id, rules)
    now = NOON
    store.createCard({ title: 'Still open' }, rules)
    const rejected = store.createCard({ title: 'Not mine' }, rules)
    store.dismissCard(rejected.id, you)
    now = NOON + MINUTE
    const done = store.createCard({ title: 'Done now' }, rules)
    store.markDone(done.id, rules)

    expect(store.closedCards(10).map(({ card, dismissedAt }) => [card.title, dismissedAt])).toEqual(
      [
        ['Done now', null],
        ['Not mine', NOON],
        ['Done long ago', null]
      ]
    )
    expect(store.closedCards(1)).toHaveLength(1)
  })

  it('refuses a rule or Claude change to a field I locked, and lets my own changes through', () => {
    const card = store.createCard({ title: 'Mine' }, rules)

    expect(store.renameCard(card.id, 'Claude name', claude)).toMatchObject({ ok: true })
    expect(store.moveCard(card.id, 'in_progress', 'agents', rules)).toMatchObject({ ok: true })

    store.renameCard(card.id, 'My name', you)
    store.moveCard(card.id, 'in_progress', 'waiting_others', you)
    store.removeLinks(card.id, ['ticket:ABC-9'], you)

    expect(store.renameCard(card.id, 'Claude again', claude)).toEqual({
      ok: false,
      refused: 'locked'
    })
    expect(store.moveCard(card.id, 'in_progress', 'waiting_me', rules)).toEqual({
      ok: false,
      refused: 'locked'
    })
    // Links are never locked: a link I took off can be put back by the rules.
    expect(store.addLinks(card.id, ['ticket:ABC-9'], rules)).toMatchObject({ ok: true })
    expect(store.getCard(card.id)).toMatchObject({
      title: 'My name',
      lane: 'waiting_others',
      links: ['ticket:ABC-9'],
      locks: { place: true, title: true }
    })
    expect(store.trailFor([card.id]).map((t) => t.actor)).toEqual([
      'rules',
      'claude',
      'rules',
      'you',
      'you',
      'you',
      'rules'
    ])

    expect(store.renameCard(card.id, 'Again mine', you)).toMatchObject({
      ok: true,
      card: { title: 'Again mine' }
    })
  })

  it('holds a place I chose until news about the card comes in', () => {
    const ticket = linkKey.ticket('ABC-9')
    const card = store.createCard({ title: 'Mine', links: [ticket] }, rules)
    store.appendEvents([event('before', NOON, [ticket])])
    store.moveCard(card.id, 'today', null, you)
    now = NOON + MINUTE

    store.appendEvents([event('other', now, ['ticket:ABC-1'])])
    expect(store.moveCard(card.id, 'in_progress', 'agents', rules)).toMatchObject({
      refused: 'locked'
    })
    expect(store.placedByMe(card.id)).toBe(NOON)

    store.appendEvents([event('after', now, [ticket])])
    expect(store.getCard(card.id)?.locks.place).toBe(false)
    expect(store.placedByMe(card.id)).toBe(NOON)
    expect(store.moveCard(card.id, 'in_progress', 'agents', rules)).toMatchObject({
      ok: true,
      card: { lane: 'agents', locks: { place: false } }
    })
    expect(store.placedByMe(card.id)).toBeNull()
  })

  it('holds a place I chose until time is spent on the card, or for two hours', () => {
    const card = store.createCard({ title: 'Mine' }, rules)
    store.moveCard(card.id, 'today', null, you)
    now = NOON + MINUTE
    const span = store.insertSpan({ start: now, end: null, kind: 'me', label: 'Mine' })
    expect(store.getCard(card.id)?.locks.place).toBe(true)
    store.updateSpan(span.id, { cardId: card.id })
    expect(store.getCard(card.id)?.locks.place).toBe(false)

    store.moveCard(card.id, 'today', null, you)
    now += PLACE_HOLD_MS - 1
    expect(store.moveCard(card.id, 'in_progress', 'agents', claude)).toMatchObject({
      refused: 'locked'
    })
    now += 1
    expect(store.moveCard(card.id, 'in_progress', 'agents', claude)).toMatchObject({ ok: true })
  })

  it('lets a fact move a locked card to Done, but not anywhere else', () => {
    const card = store.createCard({ title: 'PR', column: 'in_progress' }, rules)
    store.moveCard(card.id, 'in_progress', 'waiting_others', you)

    expect(store.moveCard(card.id, 'today', null, { ...rules, fact: true })).toMatchObject({
      ok: false
    })
    expect(
      store.markDone(card.id, { actor: 'event', reason: 'PR merged', fact: true })
    ).toMatchObject({ ok: true, card: { column: 'done', doneAt: NOON } })
  })

  it('never locks a card in Focused, and a card leaving Focused loses its lock', () => {
    const card = store.createCard({ title: 'Sync timeout' }, rules)
    const moved = store.moveCard(card.id, 'in_progress', 'focused', you)
    expect(moved).toMatchObject({ ok: true, card: { lane: 'focused', locks: { place: false } } })
    const added = store.createCard({ title: 'Pinned', column: 'in_progress', lane: 'focused' }, you)
    expect(added.locks.place).toBe(false)

    expect(store.moveCard(card.id, 'in_progress', 'waiting_me', rules)).toMatchObject({
      ok: true,
      card: { lane: 'waiting_me', locks: { place: false } }
    })
    expect(store.moveCard(card.id, 'today', null, you)).toMatchObject({
      card: { locks: { place: true } }
    })
    expect(store.moveCard(card.id, 'in_progress', 'focused', you)).toMatchObject({
      card: { locks: { place: false } }
    })
  })

  it('a new card I add is already locked; an ask from Claude can be kept or dismissed', () => {
    const mine = store.createCard({ title: 'Mine', isAsk: true }, you)
    const ask = store.createCard({ title: 'Ask', isAsk: true }, claude)
    const other = store.createCard({ title: 'Other', isAsk: true }, claude)

    expect(mine).toMatchObject({ isAsk: false, locks: { place: true, title: true } })
    expect(store.keepAsk(ask.id, you)).toMatchObject({ ok: true, card: { isAsk: false } })
    expect(store.dismissCard(ask.id, claude)).toEqual({ ok: false, refused: 'not-an-ask' })
    expect(store.dismissCard(other.id, claude)).toMatchObject({ ok: true })
    expect(store.cardsForDay(TODAY).map((c) => c.title)).toEqual(['Mine', 'Ask'])
    expect(store.renameCard(other.id, 'Gone', you)).toEqual({ ok: false, refused: 'missing' })
  })

  it('merges two cards: links, spans and trail move to the one that stays', () => {
    const into = store.createCard({ title: 'Into', links: ['ticket:ABC-1'] }, rules)
    const from = store.createCard({ title: 'From', links: ['branch:/r@x', 'ticket:ABC-1'] }, rules)
    const span = store.insertSpan({
      start: NOON,
      end: NOON + MINUTE,
      kind: 'me',
      label: 'x',
      cardId: from.id
    })

    expect(store.mergeCards(from.id, into.id, rules)).toMatchObject({
      ok: true,
      card: { title: 'Into', links: ['ticket:ABC-1', 'branch:/r@x'] }
    })
    expect(store.getCard(from.id)).toBeNull()
    expect(store.getSpan(span.id)?.cardId).toBe(into.id)
    expect(store.trailFor([into.id])).toHaveLength(3)

    // Links I edited don't stop a merge.
    const edited = store.createCard({ title: 'Edited' }, rules)
    store.addLinks(edited.id, ['url:https://example.com'], you)
    const another = store.createCard({ title: 'Another' }, rules)
    expect(store.mergeCards(another.id, edited.id, rules)).toMatchObject({ ok: true })
  })
})

describe('board store: labels', () => {
  it('labels a card, keeps a label I gave from rules and Claude, and passes it on in a merge', () => {
    const card = store.createCard({ title: 'Review PR', label: 'code-review' }, rules)
    expect(card).toMatchObject({ label: 'code-review', locks: { label: false } })

    expect(store.setLabel(card.id, 'development', claude)).toMatchObject({
      ok: true,
      card: { label: 'development' }
    })
    store.setLabel(card.id, 'docs', you)
    expect(store.setLabel(card.id, 'meeting', claude)).toEqual({ ok: false, refused: 'locked' })
    expect(store.getCard(card.id)).toMatchObject({ label: 'docs', locks: { label: true } })

    const mine = store.createCard({ title: 'Mine', label: 'planning' }, you)
    expect(mine.locks.label).toBe(true)

    const into = store.createCard({ title: 'No label yet' }, rules)
    store.mergeCards(card.id, into.id, rules)
    expect(store.getCard(into.id)).toMatchObject({ label: 'docs', locks: { label: true } })
  })

  it('sums my time per label, with time on no card, in work apps and on unlabelled cards apart', () => {
    const review = store.createCard({ title: 'Review', label: 'code-review' }, rules)
    const meeting = store.createCard({ title: 'Stand-up', label: 'meeting' }, rules)
    const plain = store.createCard({ title: 'Plain' }, rules)
    const spanOf = (start: number, minutes: number, cardId: string | null): void => {
      store.insertSpan({ start, end: start + minutes * MINUTE, kind: 'me', label: 'x', cardId })
    }
    spanOf(NOON - 3 * 60 * MINUTE, 20, review.id)
    spanOf(NOON - 2 * 60 * MINUTE, 15, meeting.id)
    spanOf(NOON - 60 * MINUTE, 10, review.id)
    spanOf(NOON - 40 * MINUTE, 5, plain.id)
    spanOf(NOON - 30 * MINUTE, 7, null)
    store.insertSpan({
      start: NOON - 22 * MINUTE,
      end: NOON - 20 * MINUTE,
      kind: 'me',
      label: 'Slack',
      cardId: null,
      context: {
        app: { bundleId: 'com.tinyspeck.slackmacgap', name: 'Slack' },
        windowTitle: null,
        herdr: null,
        repo: null,
        chrome: null,
        private: false
      }
    })
    store.insertSpan({
      start: NOON - 20 * MINUTE,
      end: NOON,
      kind: 'agent',
      label: 'x',
      cardId: review.id
    })
    // Yesterday's time is not today's.
    spanOf(NOON - DAY, 60, review.id)
    // A card of mine I dismissed still has its time.
    store.dismissCard(plain.id, you)

    const { start, end } = { start: NOON - 12 * 60 * MINUTE, end: NOON + 12 * 60 * MINUTE }
    expect(store.labelTime(start, end, NOON)).toEqual([
      { label: 'code-review', ms: 30 * MINUTE },
      { label: 'meeting', ms: 15 * MINUTE },
      { label: 'no-card', ms: 7 * MINUTE },
      { label: 'unlabelled', ms: 5 * MINUTE },
      { label: 'work-no-card', ms: 2 * MINUTE }
    ])
  })
})

describe('board store: topics', () => {
  it('brings a database from before topics up to date: its cards have no topic', async () => {
    store.close()
    dir = await mkdtemp(join(tmpdir(), 'daybreak-board-store-old-'))
    const db = new DatabaseSync(join(dir, DB_FILE))
    db.exec('CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
    MIGRATIONS.slice(0, -1).forEach((sql, index) => {
      db.exec(sql)
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(index + 1, NOON)
    })
    db.exec(
      `INSERT INTO cards (id, title, col, colour, is_ask, created_at, updated_at)
       VALUES ('old', 'Old card', 'today', 0, 0, ${NOON}, ${NOON})`
    )
    db.close()

    store = open()
    expect(store.getCard('old')).toMatchObject({ topicId: null, locks: { topic: false } })
    expect(store.openTopics()).toEqual([])
  })

  it('makes, renames and closes topics, and puts cards in them, with my changes locked', () => {
    const card = store.createCard({ title: 'Review PR #229' }, rules)
    const topic = store.createTopic({ name: 'Offline' }, claude)
    expect(topic).toMatchObject({ name: 'Offline', closedAt: null, locks: { name: false } })

    expect(store.setCardTopic(card.id, topic.id, claude).ok).toBe(true)
    expect(store.getCard(card.id)?.topicId).toBe(topic.id)
    expect(store.renameTopic(topic.id, 'Onboarding', you).ok).toBe(true)
    expect(store.renameTopic(topic.id, 'Something else', claude)).toEqual({
      ok: false,
      refused: 'locked'
    })
    expect(store.setCardTopic(card.id, null, you).ok).toBe(true)
    expect(store.setCardTopic(card.id, topic.id, claude)).toEqual({ ok: false, refused: 'locked' })

    expect(store.setTopicClosed(topic.id, true, claude).ok).toBe(true)
    expect(store.openTopics()).toEqual([])
    expect(store.closedTopics(0).map((each) => each.name)).toEqual(['Onboarding'])
    const other = store.createCard({ title: 'Other' }, rules)
    // Claude can't fill a closed topic; I can.
    expect(store.setCardTopic(other.id, topic.id, claude)).toEqual({
      ok: false,
      refused: 'missing'
    })
    expect(store.setCardTopic(other.id, topic.id, you).ok).toBe(true)
    expect(store.topicCardCount(topic.id)).toBe(1)
  })

  it('gives rule topics the same ids from the same events, and passes a topic on in a merge', () => {
    store.setIdAnchor('event-1')
    const first = store.createTopic({ name: 'A' }, rules)
    const again = BoardStore.memory(() => now)
    again.setIdAnchor('event-1')
    expect(again.createTopic({ name: 'A' }, rules).id).toBe(first.id)
    again.close()
    expect(store.createTopic({ name: 'B' }, claude).id).not.toMatch(/^t-/)

    const from = store.createCard({ title: 'From' }, rules)
    const into = store.createCard({ title: 'Into' }, rules)
    store.setCardTopic(from.id, first.id, rules)
    store.mergeCards(from.id, into.id, rules)
    expect(store.getCard(into.id)?.topicId).toBe(first.id)
  })
})

describe('board store: settings, state and files', () => {
  it('starts with the default settings, saves changes, and refuses bad ones', () => {
    expect(store.settings()).toEqual(DEFAULT_BOARD_SETTINGS)
    expect(DEFAULT_BOARD_SETTINGS).toMatchObject({
      enabled: true,
      windowTitles: false,
      pollMinutes: { github: 3, slack: 5, jira: 15 },
      foldSeconds: 30,
      focusSeconds: 90,
      awayMinutes: 5,
      paused: false
    })

    store.updateSettings({ awayMinutes: 10, paused: true })
    expect(() => store.updateSettings({ awayMinutes: 0 })).toThrow()
    expect(() => store.updateSettings({ colour: 'blue' } as never)).toThrow()

    store.close()
    store = open()
    expect(store.settings()).toMatchObject({ awayMinutes: 10, paused: true })
  })

  it('keeps the fields a change leaves out, even ones it would default', () => {
    store.updateSettings({ chromeToken: 'secret', awayMinutes: 10 })
    store.updateSettings({ windowTitles: true })
    expect(store.settings()).toMatchObject({
      chromeToken: 'secret',
      awayMinutes: 10,
      windowTitles: true
    })
    expect(BoardSettingsPatch.parse({ windowTitles: true })).toEqual({ windowTitles: true })
  })

  it('keeps small state by name and checks it when read', () => {
    store.setMeta('reasonerRun', { at: NOON, ok: true, proposed: 2, applied: 1, message: null })

    expect(store.getMeta('reasonerRun', ReasonerRun)).toMatchObject({ applied: 1 })
    store.setMeta('reasonerRun', { at: 'soon' })
    expect(store.getMeta('reasonerRun', ReasonerRun)).toBeNull()
  })

  it("writes days/<date>.json with the day's cards, spans and time", async () => {
    const card = store.createCard({ title: 'Search', label: 'support' }, rules)
    store.insertSpan({
      start: NOON - 30 * MINUTE,
      end: NOON - 10 * MINUTE,
      kind: 'me',
      label: 'Studio',
      context: { app: { bundleId: 'com.google.android.studio', name: 'Android Studio' } },
      cardId: card.id
    })
    store.insertSpan({ start: NOON - 10 * MINUTE, kind: 'private', label: 'Private' })

    const path = await exportDay(store, TODAY, NOON)

    expect(path).toBe(dayExportPath(dir, TODAY))
    expect(path).toBe(join(dir, 'days', `${TODAY}.json`))
    const written = JSON.parse(await readFile(path, 'utf8'))
    expect(written).toMatchObject({
      date: TODAY,
      cards: [{ title: 'Search' }],
      trail: [{ text: 'A rule' }],
      timeByCard: [{ cardId: card.id, ms: 20 * MINUTE, agentMs: 0 }],
      timeByApp: [
        { app: 'Android Studio', ms: 20 * MINUTE },
        { app: 'Private', ms: 10 * MINUTE }
      ],
      timeByLabel: [{ label: 'support', ms: 20 * MINUTE }]
    })
    expect(written.spans).toHaveLength(2)
  })

  it('runs each migration once, and refuses a database from a newer version', () => {
    store.close()
    store = open()
    const db = new DatabaseSync(join(dir, DB_FILE))
    expect(db.prepare('SELECT COUNT(*) AS n FROM migrations').get()).toEqual({
      n: MIGRATIONS.length
    })
    db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(99, NOON)
    db.close()
    store.close()

    expect(() => open()).toThrow(/newer Daybreak/)
    store = { close: () => {} } as BoardStore
  })
})

describe('board store: card ids', () => {
  it('gives rule cards the same ids from the same events, and mine a random one', async () => {
    const make = (target: BoardStore): string[] => {
      target.setIdAnchor('event-1')
      const first = target.createCard({ title: 'One' }, rules).id
      const second = target.createCard({ title: 'Two' }, rules).id
      target.setIdAnchor('event-2')
      const third = target.createCard({ title: 'Three' }, { actor: 'event', reason: 'A fact' }).id
      return [first, second, third]
    }
    const ids = make(store)
    const otherDir = await mkdtemp(join(tmpdir(), 'daybreak-board-store-'))
    const other = BoardStore.open(otherDir, () => now)
    try {
      expect(make(other)).toEqual(ids)
    } finally {
      other.close()
      await rm(otherDir, { recursive: true, force: true })
    }
    expect(new Set(ids).size).toBe(3)
    expect(ids[0]).toMatch(/^r-[0-9a-f]{24}$/)

    store.setIdAnchor('event-1')
    expect(store.createCard({ title: 'Again' }, rules).id).not.toBe(ids[0])
    const mine = store.createCard({ title: 'Mine' }, you).id
    expect(mine).not.toMatch(/^r-/)
    expect(store.createCard({ title: 'Kept', id: 'given' }, claude).id).toBe('given')
  })
})
