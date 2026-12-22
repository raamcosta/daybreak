import { afterEach, describe, expect, it } from 'vitest'
import { linkKey } from '@shared/board'
import { harness, time, type Harness } from '../engine/testHarness'

let h: Harness | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('the decision log, live', () => {
  it('logs each of my card actions with the card and its links at the time', async () => {
    h = await harness({ start: time(9) })
    const { actions } = h.board
    const ticket = linkKey.ticket('ABC-1')
    const a = actions.addCard({ title: 'A', column: 'today' })
    const b = actions.addCard({ title: 'B', column: 'today' })
    actions.linkCard({ cardId: a.id, key: ticket })
    actions.renameCard({ cardId: a.id, title: ' A, better ' })
    actions.labelCard({ cardId: a.id, label: 'docs' })
    actions.moveCard({ cardId: a.id, column: 'in_progress', lane: 'parked' })
    actions.placeCard({ cardId: b.id, column: 'in_progress', lane: 'parked', beforeId: a.id })
    actions.sendToBottom(b.id)
    actions.unlinkCard({ cardId: a.id, key: ticket })
    actions.markDone(a.id)
    actions.dismissAsk(b.id)

    const decisions = h.decisions()
    expect(decisions.map((each) => [each.change.op, each.cardId])).toEqual([
      ['create', a.id],
      ['create', b.id],
      ['link', a.id],
      ['rename', a.id],
      ['label', a.id],
      ['move', a.id],
      ['place', b.id],
      ['bottom', b.id],
      ['unlink', a.id],
      ['done', a.id],
      ['dismiss', b.id]
    ])
    expect(decisions.every((each) => each.actor === 'you' && each.ts === time(9))).toBe(true)
    expect(decisions[3]).toMatchObject({ links: [ticket], change: { title: 'A, better' } })
    expect(decisions[6].change).toEqual({
      op: 'place',
      column: 'in_progress',
      lane: 'parked',
      beforeId: a.id,
      beforeLinks: [ticket]
    })
    expect(decisions[9].links).toEqual([])
  })

  it('logs nothing for a change that was refused', async () => {
    h = await harness({ start: time(9) })
    expect(() => h?.board.actions.markDone('nope')).toThrow(/missing/)
    expect(h.decisions()).toEqual([])
  })
})
