import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Decision, linkKey, type DecisionInput } from '@shared/board'
import { Cards } from '../engine/cards'
import { BoardStore } from '../store'
import { DecisionPlayer } from './apply'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const rules = { actor: 'rules' as const, reason: 'A rule' }
const PR = linkKey.pr('https://github.com/o/r/pull/1')
const TICKET = linkKey.ticket('ABC-1')

let dir: string
let store: BoardStore
let focused: string[]

const decision = (input: Partial<DecisionInput> & Pick<DecisionInput, 'change'>): Decision =>
  Decision.parse({ ts: NOON, actor: 'you', cardId: 'old', links: [], ...input })

const player = (known: string[] = []): DecisionPlayer =>
  new DecisionPlayer(
    { store, cards: new Cards(store, quiet), focused: (id) => focused.push(id) },
    new Set(known)
  )

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-history-'))
  store = BoardStore.open(dir, () => NOON)
  focused = []
})

afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('replaying decisions', () => {
  it('finds the card by its id', () => {
    const card = store.createCard({ title: 'Work', id: 'same' }, rules)
    const result = player(['same']).apply(
      decision({ cardId: card.id, change: { op: 'rename', title: 'Better name' } })
    )

    expect(result).toEqual({ applied: true, cardId: 'same' })
    expect(store.getCard('same')).toMatchObject({ title: 'Better name', locks: { title: true } })
  })

  it('finds a card the rules now make under another id by its links, and gives it the old id', () => {
    const made = store.createCard({ title: 'PR', links: [PR] }, rules)
    store.insertSpan({ start: NOON - 60_000, kind: 'me', label: 'x', cardId: made.id })
    const play = player(['old'])

    expect(
      play.apply(
        decision({ links: [PR], change: { op: 'move', column: 'in_progress', lane: 'parked' } })
      )
    ).toEqual({ applied: true, cardId: 'old' })
    expect(store.getCard(made.id)).toBeNull()
    expect(store.getCard('old')).toMatchObject({ lane: 'parked', links: [PR] })
    expect(store.spansBetween(0, NOON + 1)[0].cardId).toBe('old')
    expect(store.trailFor(['old']).map((entry) => entry.text)).toContain('You moved it to Parked')
  })

  it('skips a decision no card fits, or two cards fit equally, or the match is another logged card', () => {
    store.createCard({ title: 'A', links: [TICKET] }, rules)
    store.createCard({ title: 'B', links: [TICKET] }, rules)
    store.createCard({ title: 'Logged', links: [PR], id: 'other' }, rules)
    const play = player(['old', 'other'])

    expect(
      play.apply(decision({ links: [linkKey.ticket('ABC-9')], change: { op: 'done' } }))
    ).toMatchObject({ applied: false })
    expect(play.apply(decision({ links: [TICKET], change: { op: 'done' } }))).toMatchObject({
      applied: false
    })
    expect(play.apply(decision({ links: [PR], change: { op: 'done' } }))).toMatchObject({
      applied: false
    })
    expect(play.skipped.map((each) => each.why)).toEqual([
      'No card has its id or links',
      'No card has its id or links',
      'No card has its id or links'
    ])
    expect(store.openCards().every((card) => card.column !== 'done')).toBe(true)
  })

  it("keeps my new card's id and Claude's, and lets Claude's lock refusals stand", () => {
    const play = player(['mine', 'claudes'])
    play.apply(
      decision({
        cardId: 'mine',
        change: { op: 'create', title: 'Mine', column: 'today', lane: null }
      })
    )
    play.apply(
      decision({
        cardId: 'mine',
        change: { op: 'rename', title: 'Mine, renamed' }
      })
    )
    play.apply(
      decision({
        actor: 'claude',
        cardId: 'mine',
        reason: 'A clearer name',
        change: { op: 'rename', title: 'Claude name' }
      })
    )
    play.apply(
      decision({
        actor: 'claude',
        cardId: 'claudes',
        links: [TICKET],
        reason: 'A new ask',
        change: { op: 'create', title: 'Ask', column: 'today', lane: null, isAsk: true }
      })
    )

    expect(store.getCard('mine')?.title).toBe('Mine, renamed')
    expect(store.getCard('claudes')).toMatchObject({ title: 'Ask', isAsk: true, links: [TICKET] })
    expect(play.skipped).toEqual([
      expect.objectContaining({ actor: 'claude', op: 'rename', why: 'Refused (locked)' })
    ])
  })

  it("adopts a card the rules made for Claude's new card, and moves Claude's spans by time", () => {
    const made = store.createCard({ title: 'From rules', links: [TICKET] }, rules)
    const span = store.insertSpan({ start: NOON - 10 * 60_000, end: NOON, kind: 'me', label: 's' })
    const play = player(['claudes'])
    play.apply(
      decision({
        actor: 'claude',
        cardId: 'claudes',
        links: [TICKET],
        change: { op: 'create', title: 'Ticket', column: 'today', lane: null }
      })
    )
    play.apply(
      decision({
        actor: 'claude',
        cardId: 'claudes',
        links: [TICKET],
        change: {
          op: 'link',
          keys: [],
          spans: [{ start: NOON - 10 * 60_000 + 500, end: NOON - 200 }]
        }
      })
    )

    expect(store.getCard(made.id)).toBeNull()
    expect(store.getCard('claudes')?.title).toBe('From rules')
    expect(store.getSpan(span.id)?.cardId).toBe('claudes')
  })

  it('takes the spans Claude took off a card off it again, by time', () => {
    store.createCard({ title: 'Postmortem', id: 'pm', links: [TICKET] }, rules)
    const span = store.insertSpan({ start: NOON - 10 * 60_000, end: NOON, kind: 'me', label: 's' })
    store.updateSpan(span.id, { cardId: 'pm' })
    player(['pm']).apply(
      decision({
        actor: 'claude',
        cardId: 'pm',
        links: [TICKET],
        change: { op: 'unlink', keys: [], spans: [{ start: NOON - 10 * 60_000, end: NOON }] }
      })
    )
    expect(store.getSpan(span.id)?.cardId).toBeNull()
    expect(store.getCard('pm')?.links).toEqual([TICKET])
  })

  it('takes time I took off a card off it again, and no later link by Claude puts it back', () => {
    store.createCard({ title: 'Postmortem', id: 'pm', links: [TICKET] }, rules)
    const span = store.insertSpan({ start: NOON - 10 * 60_000, end: NOON, kind: 'me', label: 's' })
    store.updateSpan(span.id, { cardId: 'pm' })
    const stretch = { start: NOON - 10 * 60_000, end: NOON }
    const play = player(['pm'])
    play.apply(
      decision({
        cardId: 'pm',
        links: [TICKET],
        change: { op: 'unlink', keys: [], spans: [stretch] }
      })
    )
    expect(store.getSpan(span.id)?.cardId).toBeNull()
    expect(store.trailFor(['pm']).at(-1)?.text).toBe('You took the time 11:50–12:00 off it')

    play.apply(
      decision({
        actor: 'claude',
        cardId: 'pm',
        links: [TICKET],
        change: { op: 'link', keys: [], spans: [stretch] }
      })
    )
    expect(store.getSpan(span.id)?.cardId).toBeNull()
  })

  it('makes my time away again, and says so on the card that had it', () => {
    store.createCard({ title: 'Postmortem', id: 'pm', links: [TICKET] }, rules)
    const span = store.insertSpan({ start: NOON - 10 * 60_000, end: NOON, kind: 'me', label: 's' })
    store.updateSpan(span.id, { cardId: 'pm' })
    const result = player().apply(
      decision({
        cardId: '',
        change: { op: 'away', spans: [{ start: NOON - 10 * 60_000, end: NOON }] }
      })
    )

    expect(result.applied).toBe(true)
    expect(store.getSpan(span.id)).toMatchObject({ kind: 'away', label: 'Away', cardId: null })
    expect(store.trailFor(['pm']).at(-1)?.text).toBe('You said 11:50–12:00 was away')
  })

  it('lets a change from a plan I asked for past my locks again, but not one the AI made alone', () => {
    store.createCard({ title: 'Mine', id: 'mine', links: [TICKET] }, rules)
    store.renameCard('mine', 'My title', { actor: 'you', reason: 'Mine' })
    const play = player(['mine'])
    const rename = (title: string, asked: boolean): Decision =>
      decision({
        actor: 'claude',
        cardId: 'mine',
        links: [TICKET],
        asked,
        change: { op: 'rename', title }
      })

    expect(play.apply(rename('On its own', false))).toMatchObject({ applied: false })
    expect(play.apply(rename('As I asked', true))).toMatchObject({ applied: true })
    expect(store.getCard('mine')?.title).toBe('As I asked')
  })

  it('hands a move to Focused to the engine', () => {
    store.createCard({ title: 'Work', id: 'old' }, rules)
    player(['old']).apply(
      decision({ change: { op: 'move', column: 'in_progress', lane: 'focused' } })
    )
    expect(focused).toEqual(['old'])
  })
})

describe('the decision log', () => {
  it('keeps decisions in order with their links, and drops broken rows', () => {
    store.recordDecision({
      ts: NOON + 1,
      actor: 'claude',
      cardId: 'b',
      links: [PR],
      reason: 'Merged',
      change: { op: 'done' }
    })
    store.recordDecision({ ts: NOON, actor: 'you', cardId: 'a', links: [], change: { op: 'keep' } })

    expect(store.hasDecisions()).toBe(true)
    expect(store.decisionsBetween(NOON, NOON + 2)).toEqual([
      {
        ts: NOON,
        actor: 'you',
        cardId: 'a',
        links: [],
        reason: null,
        asked: false,
        change: { op: 'keep' }
      },
      {
        ts: NOON + 1,
        actor: 'claude',
        cardId: 'b',
        links: [PR],
        reason: 'Merged',
        asked: false,
        change: { op: 'done' }
      }
    ])
    expect(store.decisionsBetween(NOON + 2, NOON + 3)).toEqual([])
  })
})
