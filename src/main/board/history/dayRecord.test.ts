import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DayRecord } from '@shared/board'
import { DAY_RECORD_DEBOUNCE_MS } from '..'
import {
  GHOSTTY,
  MINUTE,
  appFocus,
  harness,
  herdrFocus,
  pane,
  time,
  type Harness
} from '../engine/testHarness'
import { BoardStore } from '../store'

let h: Harness | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
})

function saved(board: Harness, day: string): DayRecord | null {
  const reader = BoardStore.open(join(board.dir, 'board'), () => board.clock.now())
  try {
    return reader.dayRecord(day)
  } finally {
    reader.close()
  }
}

describe("the day's saved board", () => {
  it('is written a minute after a change, and again with the latest board', async () => {
    h = await harness({ start: time(9) })
    const card = h.board.actions.addCard({ title: 'Write the doc', column: 'today' })
    expect(saved(h, '2026-11-26')).toBeNull()

    await h.at(time(9) + DAY_RECORD_DEBOUNCE_MS)
    expect(saved(h, '2026-11-26')?.cards.map((each) => each.title)).toEqual(['Write the doc'])

    h.board.actions.moveCard({ cardId: card.id, column: 'in_progress', lane: 'parked' })
    await h.at(time(9, 3), appFocus(GHOSTTY), herdrFocus(pane({ branch: 'fix/x' })))
    await h.at(time(9, 10))
    const record = saved(h, '2026-11-26')
    expect(record?.cards.find((each) => each.id === card.id)).toMatchObject({
      column: 'in_progress',
      lane: 'parked'
    })
    expect(record?.spans.length).toBeGreaterThan(0)
    expect(record?.timeByCard.length).toBeGreaterThan(0)
    expect(record?.date).toBe('2026-11-26')
  })

  it('is written when the Board stops, so an early quit still keeps the day', async () => {
    h = await harness({ start: time(17) })
    h.board.actions.addCard({ title: 'Late task', column: 'today' })
    await h.at(time(17) + 10_000)
    await h.board.stop()

    expect(saved(h, '2026-11-26')?.cards.map((each) => each.title)).toEqual(['Late task'])
  })

  it("keeps each day's board apart: a change just before midnight still goes to its day", async () => {
    h = await harness({ start: time(23, 58) })
    h.board.actions.addCard({ title: 'Before midnight', column: 'today' })
    await h.at(time(23, 59, 30))
    h.board.actions.addCard({ title: 'Just before midnight', column: 'today' })
    await h.at(time(9, 0, 0, 27))
    h.board.actions.addCard({ title: 'Next morning', column: 'today' })
    await h.at(time(9, 0, 0, 27) + 2 * MINUTE)

    expect(saved(h, '2026-11-26')?.cards.map((each) => each.title)).toEqual([
      'Before midnight',
      'Just before midnight'
    ])
    expect(saved(h, '2026-11-27')?.cards.map((each) => each.title)).toContain('Next morning')
  })
})
