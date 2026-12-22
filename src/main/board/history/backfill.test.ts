import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { linkKey } from '@shared/board'
import { BoardStore } from '../store'
import { backfillDecisions, changeFrom } from './backfill'
import { applyYours } from './yours'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const TICKET = linkKey.ticket('ABC-1')

let dir: string
let now: number
let store: BoardStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-backfill-'))
  now = NOON
  store = BoardStore.open(dir, () => now)
})

afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('reading my past card changes back from the trail', () => {
  it('turns each sentence of mine into the change it says', () => {
    expect(changeFrom('You moved it to Parked', 'x')).toEqual({
      op: 'move',
      column: 'in_progress',
      lane: 'parked'
    })
    expect(changeFrom('You moved it to Done', 'x')).toEqual({
      op: 'move',
      column: 'done',
      lane: null
    })
    expect(changeFrom('You moved it to the bottom', 'x')).toEqual({ op: 'bottom' })
    expect(changeFrom('You said it is not yours', 'x')).toEqual({ op: 'dismiss' })
    expect(changeFrom('You kept it: it is yours', 'x')).toEqual({ op: 'keep' })
    expect(changeFrom('You said it is already done', 'x')).toEqual({ op: 'done' })
    expect(changeFrom('You renamed it to "Better"', 'x')).toEqual({
      op: 'rename',
      title: 'Better'
    })
    expect(changeFrom('You labelled it Code review', 'x')).toEqual({
      op: 'label',
      label: 'code-review'
    })
    expect(changeFrom(`You unlinked ${TICKET}`, 'x')).toEqual({
      op: 'unlink',
      keys: [TICKET],
      spans: []
    })
    expect(changeFrom('You added it', 'Mine')).toMatchObject({ op: 'create', title: 'Mine' })
    expect(changeFrom('You moved it within Waiting for me', 'x')).toBeNull()
    expect(changeFrom('You moved it to Nowhere', 'x')).toBeNull()
  })

  it('logs them once, with the card and its links, and never twice what the log already has', () => {
    const card = store.createCard(
      { title: 'Work', links: [TICKET] },
      { actor: 'rules', reason: 'A rule' }
    )
    now = NOON + 1000
    applyYours(store, card.id, { op: 'move', column: 'in_progress', lane: 'parked' })
    now = NOON + 2000
    applyYours(store, card.id, {
      op: 'place',
      column: 'in_progress',
      lane: 'parked',
      beforeId: null,
      beforeLinks: []
    })
    now = NOON + 3000
    store.recordDecision({
      ts: now,
      actor: 'you',
      cardId: card.id,
      links: [TICKET],
      change: { op: 'keep' }
    })
    applyYours(store, card.id, { op: 'keep' })

    expect(backfillDecisions(store)).toEqual({ added: 1, skipped: 1 })
    expect(backfillDecisions(store)).toEqual({ added: 0, skipped: 0 })
    expect(store.decisionsBetween(0, NOON + 10_000)).toEqual([
      {
        ts: NOON + 1000,
        actor: 'you',
        cardId: card.id,
        links: [TICKET],
        reason: null,
        asked: false,
        change: { op: 'move', column: 'in_progress', lane: 'parked' }
      },
      expect.objectContaining({ ts: NOON + 3000, change: { op: 'keep' } })
    ])
  })
})
