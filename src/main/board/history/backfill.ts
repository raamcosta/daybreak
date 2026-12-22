import { z } from 'zod'
import {
  CARD_LABELS,
  COLUMNS,
  COLUMN_NAMES,
  LABEL_NAMES,
  LANES,
  LANE_NAMES,
  type CardLabel,
  type Column,
  type DecisionChange,
  type Lane
} from '@shared/board'
import type { BoardStore } from '../store'

/** The `getMeta` key that says the trail was already read back into decisions. */
export const BACKFILL_KEY = 'decisionsBackfilled'

export interface BackfillResult {
  /** Trail lines of mine read back as decisions. */
  added: number
  /** Trail lines of mine that say too little to do again (e.g. a move within a lane). */
  skipped: number
}

/**
 * Once: reads what I did to cards before the decision log existed back from
 * the trail's sentences, so those days replay closer to how they went.
 * Claude's lines only give its reason, not what it did, so they stay as they are.
 * A card's links are taken as they are now; the trail never kept them.
 */
export function backfillDecisions(store: BoardStore): BackfillResult {
  if (store.getMeta(BACKFILL_KEY, z.boolean())) return { added: 0, skipped: 0 }
  const result = store.transaction(() => {
    const until = store.firstDecisionTime() ?? Number.MAX_SAFE_INTEGER
    let added = 0
    let skipped = 0
    for (const entry of store.trailBy('you', until)) {
      const card = store.getCard(entry.cardId)
      const change = card ? changeFrom(entry.text, card.title) : null
      if (!card || !change) {
        skipped++
        continue
      }
      store.recordDecision({
        ts: entry.ts,
        actor: 'you',
        cardId: entry.cardId,
        links: card.links,
        change
      })
      added++
    }
    store.setMeta(BACKFILL_KEY, true)
    return { added, skipped }
  })
  return result
}

const PLACES = new Map<string, { column: Column; lane: Lane | null }>([
  ...COLUMNS.filter((column) => column !== 'in_progress').map(
    (column) => [COLUMN_NAMES[column], { column, lane: null }] as const
  ),
  ...LANES.map((lane) => [LANE_NAMES[lane], { column: 'in_progress' as const, lane }] as const)
])

const LABELS = new Map<string, CardLabel>(CARD_LABELS.map((label) => [LABEL_NAMES[label], label]))

/** The change one of my trail lines says, or null when it can't be told exactly. */
export function changeFrom(text: string, title: string): DecisionChange | null {
  switch (text) {
    case 'You added it':
      return { op: 'create', title, column: 'today', lane: null, isAsk: false, label: null }
    case 'You moved it to the bottom':
      return { op: 'bottom' }
    case 'You said it is not yours':
      return { op: 'dismiss' }
    case 'You kept it: it is yours':
      return { op: 'keep' }
    case 'You marked it done':
    case 'You said it is already done':
      return { op: 'done' }
    case 'You took its label off':
      return { op: 'label', label: null }
  }
  const moved = /^You moved it to (.+)$/.exec(text)
  if (moved) {
    const place = PLACES.get(moved[1])
    return place ? { op: 'move', ...place } : null
  }
  const renamed = /^You renamed it to "(.*)"$/.exec(text)
  if (renamed) return renamed[1].trim() ? { op: 'rename', title: renamed[1] } : null
  const labelled = /^You labelled it (.+)$/.exec(text)
  if (labelled) {
    const label = LABELS.get(labelled[1])
    return label ? { op: 'label', label } : null
  }
  const linked = /^You (un)?linked (.+)$/.exec(text)
  if (linked) {
    const keys = linked[2].split(', ').filter(Boolean)
    return linked[1] ? { op: 'unlink', keys, spans: [] } : { op: 'link', keys, spans: [] }
  }
  // "You moved it within …" says the lane but not the spot.
  return null
}
