import {
  isTopicDecision,
  type Decision,
  type DecisionActor,
  type SkippedDecision
} from '@shared/board'
import type { Cards } from '../engine/cards'
import { isIdentityKey } from '../engine/links'
import type { BoardStore, ChangeBy, ChangeResult } from '../store'
import { applyTopicChange, goalCardToTopic } from './topics'
import { applyAway, applyYours, spansWithin } from './yours'

/** Where a replay applies the logged decisions. */
export interface DecisionTarget {
  store: BoardStore
  cards: Cards
  /** The engine makes the card the focused one and moves the one there out. */
  focused(cardId: string, who: DecisionActor): void
}

export type Applied = { applied: true; cardId: string } | { applied: false; why: string }

/**
 * Applies logged decisions to a board the current rules made again. A
 * decision finds its card by id first, then by the card's links at the time.
 * When neither finds exactly one card it is skipped, never put on a guess.
 */
export class DecisionPlayer {
  readonly skipped: SkippedDecision[] = []

  /**
   * `knownIds`: every card id the log names. A card with one of those ids is
   * that card, so a decision about another card can never take it over.
   */
  constructor(
    private readonly target: DecisionTarget,
    private readonly knownIds: ReadonlySet<string>
  ) {}

  apply(decision: Decision): Applied {
    let outcome: Applied
    try {
      outcome = this.applyOne(decision)
    } catch (error) {
      outcome = { applied: false, why: error instanceof Error ? error.message : String(error) }
    }
    if (!outcome.applied) {
      this.skipped.push({
        ts: decision.ts,
        actor: decision.actor,
        op: decision.change.op,
        cardId: decision.cardId,
        why: outcome.why
      })
    }
    return outcome
  }

  /** The card the decision was about: by id, where it was merged to, then by its links. */
  resolve(id: string, links: readonly string[]): string | null {
    const { store } = this.target
    if (store.getCard(id)) return id
    const merged = store.mergedInto(id)
    if (merged && store.getCard(merged)) return merged
    const keys = links.filter(matchable)
    if (keys.length === 0) return null
    const shared = new Map<string, number>()
    for (const key of keys) {
      for (const card of store.cardsWithKey(key)) {
        shared.set(card.id, (shared.get(card.id) ?? 0) + 1)
      }
    }
    const ranked = [...shared].sort((a, b) => b[1] - a[1])
    const [best, next] = ranked
    if (!best || (next && next[1] === best[1])) return null
    const [cardId] = best
    if (this.knownIds.has(cardId)) return null
    return store.renameCardId(cardId, id) ? id : null
  }

  private applyOne(decision: Decision): Applied {
    const { change } = decision
    if (change.op === 'create') return this.create(decision)
    // A topic has no links: its id is kept by the log, and the rules make goal topics under the same id.
    if (isTopicDecision(change)) {
      const by = decision.actor === 'you' ? YOU : this.claudeBy(decision)
      const result = applyTopicChange(this.target.store, decision.cardId, change, by)
      return result.ok
        ? { applied: true, cardId: decision.cardId }
        : { applied: false, why: `Refused (${result.refused})` }
    }
    if (change.op === 'away') {
      return applyAway(this.target.store, change) > 0
        ? { applied: true, cardId: decision.cardId }
        : { applied: false, why: 'None of my time was there' }
    }
    const id = this.resolve(decision.cardId, decision.links)
    if (!id) return { applied: false, why: 'No card has its id or links' }
    if (decision.actor === 'you') {
      let mine = change
      if (change.op === 'place' && change.beforeId) {
        mine = { ...change, beforeId: this.resolve(change.beforeId, change.beforeLinks) }
      }
      if (change.op === 'merge') {
        const into = this.resolve(change.intoId, change.intoLinks)
        if (!into) return { applied: false, why: 'No card to merge it into' }
        mine = { ...change, intoId: into }
      }
      const result = applyYours(this.target.store, id, mine)
      if (result.ok && change.op === 'move' && result.card.lane === 'focused') {
        this.target.focused(id, 'you')
      }
      return outcome(result, id)
    }
    return this.claude(decision, id)
  }

  private create(decision: Decision): Applied {
    const { store, cards } = this.target
    const { change, cardId } = decision
    if (change.op !== 'create') return { applied: false, why: 'Not a new card' }
    if (store.getCard(cardId)) return { applied: false, why: 'The card is there already' }
    if (decision.actor === 'you') return outcome(applyYours(store, cardId, change), cardId)
    const links = decision.links
    // The rules now make this card by themselves: it takes the id Claude gave it.
    const existing = cards.openWithIdentity(links).filter((card) => !this.knownIds.has(card.id))
    if (existing.length === 1 && store.renameCardId(existing[0].id, cardId)) {
      cards.link(cardId, links, this.claudeBy(decision))
      return { applied: true, cardId }
    }
    const made = cards.create(
      {
        id: cardId,
        title: change.title,
        column: change.column,
        lane: change.lane,
        links,
        isAsk: change.isAsk,
        label: change.label
      },
      this.claudeBy(decision)
    )
    return { applied: true, cardId: made.id }
  }

  private claude(decision: Decision, id: string): Applied {
    const { store, cards } = this.target
    const { change } = decision
    const by = this.claudeBy(decision)
    switch (change.op) {
      case 'rename':
        return outcome(store.renameCard(id, change.title, by), id)
      case 'label':
        return outcome(store.setLabel(id, change.label, by), id)
      case 'move': {
        const result = store.moveCard(id, change.column, change.lane, by)
        if (result.ok && change.lane === 'focused') this.target.focused(id, 'claude')
        return outcome(result, id)
      }
      case 'done':
        return outcome(store.markDone(id, by), id)
      case 'dismiss':
        return outcome(store.dismissCard(id, by), id)
      case 'merge': {
        const into = this.resolve(change.intoId, change.intoLinks)
        if (!into) return { applied: false, why: 'No card to merge it into' }
        return outcome(store.mergeCards(id, into, by), into)
      }
      case 'unlink': {
        const result = store.removeLinks(id, change.keys, by)
        if (!result.ok) return outcome(result, id)
        for (const span of change.spans) {
          for (const found of spansWithin(store, span.start, span.end)) {
            if (found.cardId === id) store.updateSpan(found.id, { cardId: null })
          }
        }
        return { applied: true, cardId: id }
      }
      case 'topic':
        return outcome(store.setCardTopic(id, change.topicId, by), id)
      case 'goalTopic':
        return outcome(goalCardToTopic(store, id, change.topicId, by), id)
      case 'link': {
        if (change.keys.length > 0 && !cards.link(id, change.keys, by)) {
          return { applied: false, why: 'Refused (locked)' }
        }
        let moved = 0
        for (const span of change.spans) {
          for (const found of spansWithin(store, span.start, span.end)) {
            // Time I took off a card stays off.
            if (found.cardId !== id && !store.isKeptOff(found.id)) {
              store.updateSpan(found.id, { cardId: id })
              moved++
            }
          }
        }
        if (change.keys.length === 0 && moved > 0) store.addLinks(id, [], by)
        return { applied: true, cardId: id }
      }
      default:
        return { applied: false, why: `The AI does not ${change.op}` }
    }
  }

  private claudeBy(decision: Decision): ChangeBy {
    return {
      actor: 'claude',
      reason: decision.reason ?? 'The AI changed it',
      asked: decision.asked
    }
  }
}

const YOU: ChangeBy = { actor: 'you', reason: 'You changed the topic' }

/** Keys that name one piece of work, or one Claude session: safe to tell a card by. */
function matchable(key: string): boolean {
  return isIdentityKey(key) || key.startsWith('claude-session:')
}

function outcome(result: ChangeResult, cardId: string): Applied {
  return result.ok
    ? { applied: true, cardId }
    : { applied: false, why: `Refused (${result.refused})` }
}
