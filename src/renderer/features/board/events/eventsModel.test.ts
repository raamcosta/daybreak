import { describe, expect, it } from 'vitest'
import type { BoardEvent } from '@shared/board'
import { sourceCounts, visibleEvents } from './eventsModel'

const herdr = (id: string, kind: string, payload: unknown): BoardEvent => ({
  id,
  source: 'herdr',
  kind,
  ts: 1,
  payload,
  keys: []
})

describe('T3 Code in the events window', () => {
  const events = [
    herdr('e1', 'focus', { paneId: 'p1' }),
    herdr('e2', 'focus', { paneId: 't3:mcp:a' }),
    herdr('e3', 'panes', { panes: [], host: 't3' }),
    herdr('e4', 'panes', { panes: [] }),
    herdr('e5', 'pane-closed', { paneId: 't3:mcp:a' })
  ]

  it('counts its events apart from herdr', () => {
    expect(sourceCounts(events)).toEqual([
      { source: 'herdr', count: 2 },
      { source: 't3', count: 3 }
    ])
  })

  it('shows only its events when its chip is picked', () => {
    expect(visibleEvents(events, new Set(['t3']), '').map((event) => event.id)).toEqual([
      'e5',
      'e3',
      'e2'
    ])
    expect(visibleEvents(events, new Set(['herdr']), '').map((event) => event.id)).toEqual([
      'e4',
      'e1'
    ])
  })
})
