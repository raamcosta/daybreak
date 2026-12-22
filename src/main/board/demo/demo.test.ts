import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LANES, boardDay, type BoardSnapshot } from '@shared/board'
import { createBoard, type Board } from '..'
import { FakeIpc } from '../testSupport'
import { demoBoardHost } from '.'

let dir: string
let board: Board | undefined

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybreak-board-demo-'))
})

afterEach(async () => {
  await board?.stop()
  await rm(dir, { recursive: true, force: true })
})

async function demoSnapshot(now: Date): Promise<BoardSnapshot> {
  const host = demoBoardHost(join(dir, 'board'), now)
  board = createBoard({ ...host, ipc: new FakeIpc(), push: () => {}, log: quiet })
  await board.start()
  return board.snapshot(boardDay(host.clock?.now() ?? 0))
}

const quiet = { info: () => {}, warn: () => {}, error: () => {} }

describe('demo board', () => {
  it('has cards in every column and lane, a day of spans, and input statuses, at 15:40', async () => {
    // At 2 am, the demo still looks like mid-afternoon.
    const snapshot = await demoSnapshot(new Date(2026, 10, 26, 2, 0))

    expect(new Date(snapshot.at).getHours()).toBe(15)
    expect(snapshot.health.state).toBe('ok')
    for (const column of ['today', 'done'] as const) {
      expect(snapshot.cards.some((c) => c.column === column)).toBe(true)
    }
    for (const lane of LANES) expect(snapshot.cards.some((c) => c.lane === lane)).toBe(true)
    expect(snapshot.cards.some((c) => c.isAsk)).toBe(true)
    expect(snapshot.cards.some((c) => c.fromYesterday)).toBe(true)
    expect(new Set(snapshot.spans.map((s) => s.kind))).toEqual(
      new Set(['me', 'agent', 'away', 'paused', 'private'])
    )
    expect(snapshot.now).toMatchObject({ kind: 'me', label: expect.stringContaining('Ghostty') })
    expect(snapshot.timeByCard.length).toBeGreaterThan(3)
    expect(snapshot.timeByApp.map((a) => a.app)).toContain('Private')
    expect(new Set(snapshot.collectors.map((c) => c.state))).toEqual(
      new Set(['live', 'polling', 'off', 'error', 'needs-setup'])
    )
    expect(snapshot.reasoner).toMatchObject({ ok: true })
    expect(snapshot.trail.length).toBeGreaterThan(snapshot.cards.length)
  })

  it('seeds once, so a second start keeps my changes', async () => {
    const first = await demoSnapshot(new Date(2026, 10, 26, 10, 0))
    board?.actions.markDone(first.cards[0].id)
    await board?.stop()

    const second = await demoSnapshot(new Date(2026, 10, 26, 10, 0))

    expect(second.cards).toHaveLength(first.cards.length)
    expect(second.cards.find((c) => c.id === first.cards[0].id)?.column).toBe('done')
  })
})
