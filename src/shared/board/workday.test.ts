import { describe, expect, it } from 'vitest'
import { dayRange } from './days'
import type { Span, SpanKind } from './model'
import { workStart } from './workday'

const DAY = '2026-12-03'
const at = (hour: number, minute = 0, second = 0): number =>
  dayRange(DAY).start + ((hour * 60 + minute) * 60 + second) * 1000

let next = 0
function span(kind: SpanKind, start: number, end: number | null): Span {
  next += 1
  return { id: `s${next}`, start, end, kind, context: null, label: kind, cardId: null }
}

describe('when my working day began', () => {
  it('is not a lone input before going away again', () => {
    const spans = [
      span('away', at(20), at(7, 59, 22)),
      span('me', at(7, 59, 22), at(7, 59, 22)),
      span('away', at(7, 59, 22), at(9, 4)),
      span('me', at(9, 4), at(9, 6)),
      span('me', at(9, 6), null)
    ]
    expect(workStart(spans, DAY, at(9, 6, 30))).toBe(at(9, 4))
  })

  it('needs 3 minutes in a row, over any number of stretches', () => {
    const spans = [
      span('me', at(8), at(8, 1)),
      span('private', at(8, 1), at(8, 2)),
      span('away', at(8, 2), at(8, 30)),
      span('me', at(8, 30), at(8, 32)),
      span('private', at(8, 32), at(8, 33)),
      span('away', at(8, 33), at(9))
    ]
    expect(workStart(spans, DAY, at(9))).toBe(at(8, 30))
  })

  it('counts a stretch still going, and nothing before 07:00 or from agents', () => {
    const spans = [
      span('me', at(6), at(6, 30)),
      span('agent', at(7, 10), at(7, 40)),
      span('away', at(6, 30), at(8)),
      span('me', at(8), null)
    ]
    expect(workStart(spans, DAY, at(8, 0, 20))).toBe(at(8))
    expect(workStart(spans.slice(0, 3), DAY, at(8))).toBeNull()
  })
})
