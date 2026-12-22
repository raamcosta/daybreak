import { LABEL_NAMES, placeName, type DecisionChange, type Span } from '@shared/board'
import { clockTime } from '../engine/text'
import type { BoardStore, ChangeBy, ChangeResult } from '../store'
import { goalCardToTopic } from './topics'

const you = (reason: string): ChangeBy => ({ actor: 'you', reason })

/**
 * Applies one of my changes to a card. The live Board and a replay both come
 * here, so a replayed day reads the same as the day did. Focused is left to
 * the caller: only the engine can move the card that was there out.
 */
export function applyYours(
  store: BoardStore,
  cardId: string,
  change: DecisionChange
): ChangeResult {
  switch (change.op) {
    case 'create': {
      const card = store.createCard(
        { id: cardId, title: change.title, column: change.column, lane: change.lane },
        you('You added it')
      )
      return { ok: true, card }
    }
    case 'move':
      return store.moveCard(
        cardId,
        change.column,
        change.lane,
        you(`You moved it to ${placeName(change.column, change.lane)}`)
      )
    case 'place': {
      const card = store.getCard(cardId)
      const moving =
        !card ||
        card.column !== change.column ||
        (change.column === 'in_progress' && card.lane !== (change.lane ?? 'waiting_me'))
      const name = placeName(change.column, change.lane)
      const reason = moving ? `You moved it to ${name}` : `You moved it within ${name}`
      return store.placeCard(cardId, change.column, change.lane, change.beforeId, you(reason))
    }
    case 'rename':
      return store.renameCard(
        cardId,
        change.title,
        you(`You renamed it to "${change.title.trim()}"`)
      )
    case 'label':
      return store.setLabel(
        cardId,
        change.label,
        you(
          change.label ? `You labelled it ${LABEL_NAMES[change.label]}` : 'You took its label off'
        )
      )
    case 'link': {
      if (change.keys.length > 0 || change.spans.length === 0) {
        const linked = store.addLinks(
          cardId,
          change.keys,
          you(`You linked ${change.keys.join(', ')}`)
        )
        if (!linked.ok || change.spans.length === 0) return linked
      }
      const moved = myTimeIn(store, change.spans).filter((span) => span.cardId !== cardId)
      return store.moveSpansTo(
        cardId,
        moved.map((span) => span.id),
        you(`You put the time ${stretches(change.spans)} on it`)
      )
    }
    case 'unlink': {
      if (change.keys.length > 0 || change.spans.length === 0) {
        const unlinked = store.removeLinks(
          cardId,
          change.keys,
          you(`You unlinked ${change.keys.join(', ')}`)
        )
        if (!unlinked.ok || change.spans.length === 0) return unlinked
      }
      const taken = myTimeIn(store, change.spans).filter((span) => span.cardId === cardId)
      return store.takeSpansOff(
        cardId,
        taken.map((span) => span.id),
        you(`You took the time ${stretches(change.spans)} off it`)
      )
    }
    case 'done': {
      const reason = store.getCard(cardId)?.isAsk
        ? 'You said it is already done'
        : 'You marked it done'
      return store.markDone(cardId, you(reason))
    }
    case 'bottom':
      return store.sendToBottom(cardId, you('You moved it to the bottom'))
    case 'keep':
      return store.keepAsk(cardId, you('You kept it: it is yours'))
    case 'dismiss':
      return store.dismissCard(cardId, you('You said it is not yours'))
    case 'merge': {
      const title = store.getCard(cardId)?.title
      return store.mergeCards(
        cardId,
        change.intoId,
        you(title ? `You merged "${title}" into it` : 'You merged a card into it')
      )
    }
    case 'topic': {
      const name = change.topicId ? store.getTopic(change.topicId)?.name : null
      return store.setCardTopic(
        cardId,
        change.topicId,
        you(name ? `You put it in the topic "${name}"` : 'You took it out of its topic')
      )
    }
    case 'goalTopic':
      return goalCardToTopic(store, cardId, change.topicId, you('You made it a topic'))
    default:
      // A change to a topic itself, or away time, has no card to apply to.
      return { ok: false, refused: 'missing' }
  }
}

/**
 * Marks my time in the stretches as away. Live and in a replay alike; it is
 * about no card. Returns how many spans changed.
 */
export function applyAway(
  store: BoardStore,
  change: Extract<DecisionChange, { op: 'away' }>
): number {
  const spans = myTimeIn(store, change.spans)
  if (spans.length === 0) return 0
  store.markAway(
    spans.map((span) => span.id),
    you(`You said ${stretches(change.spans)} was away`)
  )
  return spans.length
}

function myTimeIn(store: BoardStore, stretches: { start: number; end: number | null }[]): Span[] {
  return stretches.flatMap((stretch) =>
    spansWithin(store, stretch.start, stretch.end).filter((span) => span.kind === 'me')
  )
}

function stretches(spans: { start: number; end: number | null }[]): string {
  return spans
    .map((stretch) => `${clockTime(stretch.start)}–${clockTime(stretch.end ?? stretch.start)}`)
    .join(', ')
}

/** The spans that lie mostly inside a stretch of time that was moved. */
export function spansWithin(store: BoardStore, start: number, end: number | null): Span[] {
  const until = end ?? start + 1
  return store
    .spansBetween(start, until)
    .filter((span) => span.kind !== 'away')
    .filter((span) => {
      const spanEnd = span.end ?? until
      const overlap = Math.min(spanEnd, until) - Math.max(span.start, start)
      return overlap * 2 >= spanEnd - span.start
    })
}
