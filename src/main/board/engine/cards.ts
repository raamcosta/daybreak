import {
  LABEL_NAMES,
  parseBranchKey,
  placeName,
  type Card,
  type CardLabel,
  type Column,
  type Lane
} from '@shared/board'
import type { BoardStore, ChangeBy, NewCard } from '../store'
import type { Logger } from '../types'
import { isIdentityKey, prNumberOf } from './links'

/** How much of a cut tab name must be left for it to name a card. */
const MIN_CUT_NAME = 20

export interface FindOptions {
  /** The context's own branch key: a weaker key can't pick a card that is on another branch of that repo. */
  branchKey?: string | null
  /** The context's Claude session: a pane or URL key can't pick a card of another session. */
  sessionKey?: string | null
  /** Done cards count too (for time on a card), but open ones win. */
  includeDone?: boolean
  /** A PR number with no repo: when no key finds a card, the one open card with a PR of that number. */
  prNumber?: string | null
}

/**
 * The linker and the card moves the rules make, on top of the store. Code
 * only: keys find cards, a card that gains a key another open card has is
 * merged with it, and a move to where the card already is writes nothing.
 */
export class Cards {
  /** Merges waiting for a list of changes to finish; null when none is being applied. */
  private held: { cardId: string; keys: string[]; eventIds?: string[] }[] | null = null

  constructor(
    private readonly store: BoardStore,
    private readonly log: Logger
  ) {}

  get(id: string): Card | null {
    return this.store.getCard(id)
  }

  /** The card the first key (strongest first) finds. */
  find(keys: string[], options: FindOptions = {}): Card | null {
    for (const key of keys) {
      const found = this.store
        .cardsWithKey(key)
        .filter((card) => options.includeDone || card.column !== 'done')
        .filter(
          (card) =>
            isIdentityKey(key) ||
            (!conflicts(card, options.branchKey ?? null) &&
              !otherSession(card, key, options.sessionKey ?? null))
        )
        .sort((a, b) => Number(a.column === 'done') - Number(b.column === 'done'))
      if (found[0]) return found[0]
    }
    return options.prNumber ? this.withPrNumber(options.prNumber) : null
  }

  /** Another repo may have a PR of the same number, so only a single open card counts. */
  private withPrNumber(prNumber: string): Card | null {
    const cards = this.store
      .openCards()
      .filter((card) =>
        card.links.some(
          (key) => key.startsWith('pr:') && prNumberOf(key.slice('pr:'.length)) === `#${prNumber}`
        )
      )
    return cards.length === 1 ? cards[0] : null
  }

  /**
   * The one open card a herdr tab is named after: the same title, or its start
   * when the name was cut short with "…". A short cut name says too little to
   * pick a card, and so does a name that fits more than one.
   */
  namedBy(tabName: string | null): Card | null {
    const name = tabName?.trim()
    if (!name) return null
    const cut = name.endsWith('…')
    const start = cut ? name.slice(0, -1).trimEnd() : name
    if (cut && start.length < MIN_CUT_NAME) return null
    const named = this.store
      .openCards()
      .filter((card) => (cut ? card.title.startsWith(start) : card.title === name))
    return named.length === 1 ? named[0] : null
  }

  /** Every open card that has one of these identity keys. */
  openWithIdentity(keys: string[]): Card[] {
    const found = new Map<string, Card>()
    for (const key of keys.filter(isIdentityKey)) {
      for (const card of this.store.cardsWithKey(key)) {
        if (card.column !== 'done') found.set(card.id, card)
      }
    }
    return [...found.values()]
  }

  /**
   * The newest dismissed card for one of these keys, if any. Only a pull request or a
   * Slack thread counts: they name one thing I said is not mine. A branch, ticket or
   * session can carry new work later, so dismissing a card doesn't block them.
   */
  dismissedFor(keys: string[]): { id: string; dismissedAt: number } | null {
    const found = keys
      .filter((key) => key.startsWith('pr:') || key.startsWith('slack:'))
      .flatMap((key) => this.store.dismissedWithKey(key))
      .sort((a, b) => b.dismissedAt - a.dismissedAt)
    return found[0] ?? null
  }

  create(input: NewCard, by: ChangeBy): Card {
    const card = this.store.createCard(input, by)
    return this.mergeShared(card, input.links ?? [], by.eventIds)
  }

  /**
   * Adds the keys the card lacks. When one of them is on another open card,
   * the two are merged. Returns the card the keys ended up on, or null when
   * its links are locked.
   */
  link(cardId: string, keys: string[], by: ChangeBy): Card | null {
    const card = this.store.getCard(cardId)
    if (!card) return null
    const fresh = [...new Set(keys)].filter((key) => key && !card.links.includes(key))
    if (fresh.length === 0) return card
    const result = this.store.addLinks(cardId, fresh, by)
    if (!result.ok) return null
    return this.mergeShared(result.card, fresh, by.eventIds)
  }

  /** Moves the card unless it is already there. Returns false when refused or not needed. */
  move(card: Card, column: Column, lane: Lane | null, by: ChangeBy): boolean {
    const place = card.ongoing ? ongoingPlace(card, column, lane, by) : { column, lane, by }
    if (!place) return false
    if (
      card.column === place.column &&
      (place.column !== 'in_progress' || card.lane === place.lane)
    ) {
      return false
    }
    return this.store.moveCard(card.id, place.column, place.lane, place.by).ok
  }

  /**
   * Labels a card that has no label yet. Rules only fill the gap: a label the
   * reasoner or I gave stays.
   */
  labelIfNone(card: Card, label: CardLabel, by: Omit<ChangeBy, 'reason'> & { why: string }): Card {
    if (card.label !== null || card.locks.label) return card
    const { why, ...rest } = by
    const result = this.store.setLabel(card.id, label, {
      ...rest,
      reason: `Labelled ${LABEL_NAMES[label]}: ${why}`
    })
    return result.ok ? result.card : card
  }

  /** Moves several open cards into one. Returns the one left. */
  merge(cards: Card[], why: string, eventIds?: string[]): Card {
    const [into, ...rest] = [...cards].sort(mergeOrder)
    let kept = into
    for (const from of rest) {
      const result = this.store.mergeCards(from.id, kept.id, {
        actor: 'rules',
        reason: `Merged with "${from.title}": ${why}`,
        eventIds
      })
      if (result.ok) kept = result.card
      else this.log.info(`Did not merge "${from.title}" into "${kept.title}" (${result.refused})`)
    }
    return kept
  }

  /**
   * Runs `work` with merges of shared keys held back, then makes them. A list
   * of changes is judged as a whole: a card split in two shares its keys for
   * a moment, and merging then would undo the split halfway.
   */
  holdingMerges<T>(work: () => T): T {
    if (this.held) return work()
    this.held = []
    try {
      return work()
    } finally {
      const held = this.held
      this.held = null
      for (const each of held) {
        const card = this.store.getCard(each.cardId)
        if (card) this.mergeShared(card, each.keys, each.eventIds)
      }
    }
  }

  private mergeShared(card: Card, keys: string[], eventIds?: string[]): Card {
    if (this.held) {
      this.held.push({ cardId: card.id, keys, eventIds })
      return card
    }
    let kept = card
    for (const key of keys.filter(isIdentityKey)) {
      const others = this.store.cardsWithKey(key).filter((other) => other.column !== 'done')
      if (others.length < 2 || !others.some((other) => other.id === kept.id)) continue
      kept = this.merge(others, `both have ${keyName(key)}`, eventIds)
    }
    return kept
  }
}

/** The card to keep comes first: the one I named, then the focused one, then the oldest. */
function mergeOrder(a: Card, b: Card): number {
  const score = (card: Card): number =>
    (card.locks.title ? 4 : 0) + (card.lane === 'focused' ? 2 : 0) + (card.locks.place ? 1 : 0)
  return score(b) - score(a) || a.createdAt - b.createdAt
}

/** The card is on another branch of the same repo as `branchKey`. */
function conflicts(card: Card, branchKey: string | null): boolean {
  const own = branchKey ? parseBranchKey(branchKey) : null
  if (!own) return false
  return card.links.some((key) => {
    const other = parseBranchKey(key)
    return !!other && other.repoPath === own.repoPath && other.branch !== own.branch
  })
}

/** The card belongs to another Claude session, and `key` is not that session's own key. */
function otherSession(card: Card, key: string, sessionKey: string | null): boolean {
  if (!sessionKey || key === sessionKey) return false
  const sessions = card.links.filter((link) => link.startsWith('claude-session:'))
  return sessions.length > 0 && !sessions.includes(sessionKey)
}

/** A key as the trail shows it, e.g. `ABC-101` or `fix/x`. */
export function keyName(key: string): string {
  const branch = parseBranchKey(key)
  if (branch) return branch.branch
  const at = key.indexOf(':')
  return at > 0 ? key.slice(at + 1) : key
}

/** e.g. "Moved to Waiting for me". */
export function movedTo(column: Column, lane: Lane | null): string {
  return `Moved to ${placeName(column, lane)}`
}

/**
 * Where rules and facts may take a card whose home is Ongoing: into Focused
 * or Agents working, and back home from there instead of Waiting for me.
 * Anything else (a merged PR to Done, a review to Waiting on others) leaves
 * it where it is: only I or Claude close or move ongoing work.
 */
function ongoingPlace(
  card: Card,
  column: Column,
  lane: Lane | null,
  by: ChangeBy
): { column: Column; lane: Lane | null; by: ChangeBy } | null {
  if (by.actor === 'you' || by.actor === 'claude') return { column, lane, by }
  if (column === 'in_progress' && (lane === 'focused' || lane === 'agents')) {
    return { column, lane, by }
  }
  const passing = card.lane === 'focused' || card.lane === 'agents'
  if (!passing || column !== 'in_progress' || lane !== 'waiting_me') return null
  const reason = by.reason.replace(/^Moved to Waiting for me/, 'Moved to Ongoing')
  return { column, lane: 'ongoing', by: { ...by, reason } }
}
