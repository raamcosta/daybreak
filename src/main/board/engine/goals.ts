import { z } from 'zod'
import { JournalGoals, type BoardEvent, type Card } from '@shared/board'
import type { BoardStore } from '../store'
import type { Cards } from './cards'
import { payloadOf } from './context'
import type { TicketKeys } from './tickets'

/** The `getMeta` key that ties each goal text to its card. */
export const JOURNAL_GOALS_KEY = 'journalGoals'

const GoalCards = z.record(
  z.string(),
  z.object({
    cardId: z.string(),
    date: z.string(),
    /** The goal joined a card of real work: removing the goal never dismisses that card. */
    joined: z.boolean().optional()
  })
)
type GoalCards = z.infer<typeof GoalCards>

/** The `getMeta` key that ties each goal text to its topic, for goals that are topics. */
export const JOURNAL_TOPICS_KEY = 'journalTopics'

const GoalTopics = z.record(z.string(), z.object({ topicId: z.string(), date: z.string() }))
type GoalTopics = z.infer<typeof GoalTopics>

const CHECKBOX = /^\[( |x|X)\]\s*/
/** Goals not seen for this long are forgotten. */
const FORGET_DAYS = 30

/**
 * One card per goal in today's journal note. A goal keeps its card while its
 * text stays the same (also when it moves to the next day's note), so a
 * journal event never makes a second card. A ticked goal (`[x]`) is done. A
 * goal I remove takes its card with it, unless I already worked on the card.
 * A goal card I dismiss is not made again while the goal stays.
 *
 * A goal is often named after work that has its own card (a PR, an agent):
 * then the goal joins that card instead, by a ticket key in its text or by
 * sharing most of its words with one card's title. A goal whose card was
 * merged follows it to the card it went into.
 *
 * A goal with points under it is a topic, not a card: the points are its
 * parts, and each has (or gets) its own card in the topic. A one-line goal
 * stays a card, unless Claude later sees it is really a topic and turns its
 * card into one (`goalBecameTopic`). A ticked topic goal closes its topic; a
 * removed one closes it while no card is in it yet.
 */
export class Goals {
  constructor(
    private readonly store: BoardStore,
    private readonly cards: Cards,
    private readonly tickets: TicketKeys,
    private readonly now: () => number
  ) {}

  handle(event: BoardEvent): void {
    if (event.source !== 'journal' || event.kind !== 'goals') return
    const journal = payloadOf(JournalGoals, event)
    if (!journal) return
    const map: GoalCards = this.store.getMeta(JOURNAL_GOALS_KEY, GoalCards) ?? {}
    const topics: GoalTopics = this.store.getMeta(JOURNAL_TOPICS_KEY, GoalTopics) ?? {}
    const open = new Set(this.store.openCards().map((card) => card.id))
    const by = { actor: 'event' as const, eventIds: [event.id] }
    const seen = new Set<string>()

    for (const raw of journal.goals) {
      const ticked = /^\[(x|X)\]/.test(raw.trim())
      const text = raw.trim().replace(CHECKBOX, '').trim()
      const goal = normalize(text)
      if (!goal || seen.has(goal)) continue
      seen.add(goal)
      const points = (journal.points[raw] ?? []).filter((point) => point.trim())
      if (this.asTopic(goal, text, ticked, points.length > 0, map, topics, journal.date, by)) {
        continue
      }
      let known = map[goal]
      const mergedInto = known ? this.store.mergedInto(known.cardId) : null
      if (known && mergedInto) known = { cardId: mergedInto, date: known.date, joined: true }
      const card = known ? this.store.getCard(known.cardId) : null
      if (card && (open.has(card.id) || card.column === 'done')) {
        map[goal] = { ...known, cardId: card.id, date: journal.date }
        if (ticked && card.column !== 'done') {
          this.cards.move(card, 'done', null, {
            ...by,
            fact: true,
            reason: 'Done: you ticked it off in your journal'
          })
        }
        continue
      }
      // A goal card I dismissed stays dismissed while the goal is in the note.
      if (card) {
        map[goal] = { ...known, cardId: card.id, date: journal.date }
        continue
      }
      const work = ticked ? null : this.workFor(text, map)
      if (work) {
        this.store.addLinks(work.id, [], {
          ...by,
          reason: `Joined the goal "${text}" in today's journal note`
        })
        map[goal] = { cardId: work.id, date: journal.date, joined: true }
        continue
      }
      const made = this.cards.create(
        { title: text, column: ticked ? 'done' : 'today', links: this.tickets.keysIn(text) },
        { ...by, reason: "Created: a goal in today's journal note" }
      )
      map[goal] = { cardId: made.id, date: journal.date }
    }

    for (const [goal, entry] of Object.entries(map)) {
      if (seen.has(goal)) continue
      if (entry.date === journal.date) {
        const card = this.store.getCard(entry.cardId)
        if (card && !entry.joined && open.has(card.id) && this.untouched(card)) {
          this.store.dismissCard(card.id, {
            ...by,
            fact: true,
            reason: "Dismissed: the goal is no longer in today's journal note"
          })
          delete map[goal]
        } else {
          // Kept, but no longer "removed today" again on the next change of the note.
          map[goal] = { ...entry, date: '' }
        }
      } else if (entry.date < daysBefore(journal.date, FORGET_DAYS)) {
        delete map[goal]
      }
    }
    for (const [goal, entry] of Object.entries(topics)) {
      if (seen.has(goal)) continue
      if (entry.date === journal.date) {
        const topic = this.store.getTopic(entry.topicId)
        if (topic && topic.closedAt === null && this.store.topicCardCount(topic.id) === 0) {
          this.store.setTopicClosed(topic.id, true, {
            ...by,
            reason: "Closed: the goal is no longer in today's journal note"
          })
        }
        topics[goal] = { ...entry, date: '' }
      } else if (entry.date < daysBefore(journal.date, FORGET_DAYS)) {
        delete topics[goal]
      }
    }
    this.store.setMeta(JOURNAL_GOALS_KEY, map)
    this.store.setMeta(JOURNAL_TOPICS_KEY, topics)
  }

  /**
   * Handles a goal that is (or now becomes) a topic; false when it is a card.
   * A goal gains points just after its line is written, so a card the journal
   * made for it and nobody touched yet gives way to the topic.
   */
  private asTopic(
    goal: string,
    text: string,
    ticked: boolean,
    hasPoints: boolean,
    map: GoalCards,
    topics: GoalTopics,
    date: string,
    by: { actor: 'event'; eventIds: string[] }
  ): boolean {
    const known = topics[goal]
    if (known) {
      topics[goal] = { ...known, date }
      const topic = this.store.getTopic(known.topicId)
      if (ticked && topic && topic.closedAt === null) {
        this.store.setTopicClosed(topic.id, true, {
          ...by,
          fact: true,
          reason: 'Closed: you ticked it off in your journal'
        })
      }
      return true
    }
    if (!hasPoints) return false
    const entry = map[goal]
    if (entry) {
      const card = this.store.getCard(entry.cardId)
      if (entry.joined || !card || card.column === 'done' || !this.untouched(card)) return false
      this.store.dismissCard(card.id, {
        ...by,
        fact: true,
        reason: 'Dismissed: the goal has points now, so it is a topic'
      })
      delete map[goal]
    }
    const topic = this.store.createTopic({ name: text }, { ...by, reason: 'A goal with points' })
    if (ticked) {
      this.store.setTopicClosed(topic.id, true, { ...by, fact: true, reason: 'Ticked off' })
    }
    topics[goal] = { topicId: topic.id, date }
    return true
  }

  /**
   * The goal whose own card this is maps to the topic from now on, so the
   * journal doesn't make the card again. False when the card is no goal's own.
   */
  static goalBecameTopic(store: BoardStore, cardId: string, topicId: string): boolean {
    const map = store.getMeta(JOURNAL_GOALS_KEY, GoalCards) ?? {}
    const found = Object.entries(map).find(([, entry]) => entry.cardId === cardId && !entry.joined)
    if (!found) return false
    const [goal, entry] = found
    delete map[goal]
    const topics = store.getMeta(JOURNAL_TOPICS_KEY, GoalTopics) ?? {}
    topics[goal] = { topicId, date: entry.date }
    store.setMeta(JOURNAL_GOALS_KEY, map)
    store.setMeta(JOURNAL_TOPICS_KEY, topics)
    return true
  }

  /** Each topic made from a goal, with whether the goal is in the latest note and its points there. */
  static goalTopics(store: BoardStore): Map<string, { inLatestNote: boolean; points: string[] }> {
    const topics = store.getMeta(JOURNAL_TOPICS_KEY, GoalTopics) ?? {}
    const inNote = latestNote(store)
    const result = new Map<string, { inLatestNote: boolean; points: string[] }>()
    for (const [goal, entry] of Object.entries(topics)) {
      const points = inNote.get(goal)
      result.set(entry.topicId, { inLatestNote: points !== undefined, points: points ?? [] })
    }
    return result
  }

  /**
   * Each goal card, with whether its goal is in the latest journal note and the
   * points under it there. A goal only in an earlier note may be carried on by today's.
   */
  static goalCards(store: BoardStore): Map<string, { inLatestNote: boolean; points: string[] }> {
    const map = store.getMeta(JOURNAL_GOALS_KEY, GoalCards) ?? {}
    const inNote = latestNote(store)
    const result = new Map<string, { inLatestNote: boolean; points: string[] }>()
    for (const [goal, entry] of Object.entries(map)) {
      if (entry.joined) continue
      const points = inNote.get(goal)
      result.set(entry.cardId, { inLatestNote: points !== undefined, points: points ?? [] })
    }
    return result
  }

  /**
   * A goal card still as the journal made it joins a card of the same work made since
   * (the PR or agent often comes after the note). Call after cards may have been made.
   */
  rejoin(): void {
    const map: GoalCards | null = this.store.getMeta(JOURNAL_GOALS_KEY, GoalCards)
    if (!map) return
    let changed = false
    const open = new Map(this.store.openCards().map((card) => [card.id, card]))
    let candidates = [...open.values()]
    for (const [goal, entry] of Object.entries(map)) {
      if (entry.joined) continue
      const card = open.get(entry.cardId)
      if (!card || !this.untouched(card)) continue
      const work = this.workFor(card.title, map, candidates)
      if (!work) continue
      const merged = this.store.mergeCards(card.id, work.id, {
        actor: 'rules',
        reason: `Joined the goal "${card.title}" in today's journal note`
      })
      if (!merged.ok) continue
      candidates = this.store.openCards()
      map[goal] = { ...entry, cardId: work.id, joined: true }
      changed = true
    }
    if (changed) this.store.setMeta(JOURNAL_GOALS_KEY, map)
  }

  /** The one open card, not a goal's own, that is clearly this goal's work. */
  private workFor(
    text: string,
    map: GoalCards,
    open: Card[] = this.store.openCards()
  ): Card | null {
    const goalCards = new Set(
      Object.values(map)
        .filter((entry) => !entry.joined)
        .map((entry) => entry.cardId)
    )
    const candidates = open.filter((card) => !goalCards.has(card.id) && !card.isAsk)
    const tickets = this.tickets.keysIn(text)
    if (tickets.length > 0) {
      const byTicket = candidates.filter((card) => tickets.some((key) => card.links.includes(key)))
      return byTicket.length === 1 ? (byTicket[0] ?? null) : null
    }
    const words = significantWords(text)
    const scored = candidates
      .map((card) => {
        const theirs = significantWords(card.title)
        return { card, shared: [...words].filter((word) => theirs.has(word)).length }
      })
      .filter(({ shared }) => shared >= MIN_SHARED_WORDS && shared * 2 >= words.size)
      .sort((a, b) => b.shared - a.shared)
    const [best, next] = scored
    if (!best || (next && next.shared === best.shared)) return null
    return best.card
  }

  /** Still as the journal made it: in Today, no trail but its creation, no time on it, nothing locked. */
  private untouched(card: Card): boolean {
    if (card.column !== 'today' || card.locks.place || card.locks.title) {
      return false
    }
    if (this.store.trailCount(card.id) > 1) return false
    return !this.store.hasSpanOn(card.id, card.createdAt, this.now() + 1)
  }
}

/** A goal joins a card only by this many shared words, and at least half of its own. */
const MIN_SHARED_WORDS = 3
const STOP_WORDS = new Set(
  'the and for with from into onto that this then than when what which our your their its are was were has have had not but all any out off via per about after before follow up add fix make get run use new old one two'.split(
    ' '
  )
)

/** Lowercase words of three letters or more, a plural `s` dropped, without filler words. */
function significantWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word))
    .map((word) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word))
  return new Set(words)
}

/** The goals of the latest journal note, by their normalized text, with their points. */
function latestNote(store: BoardStore): Map<string, string[]> {
  const latest = store.latestEvent('journal', 'goals', 0)
  const journal = latest ? payloadOf(JournalGoals, latest) : null
  const inNote = new Map<string, string[]>()
  for (const raw of journal?.goals ?? []) {
    const text = raw.trim().replace(CHECKBOX, '').trim()
    inNote.set(normalize(text), journal?.points[raw] ?? [])
  }
  return inNote
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function daysBefore(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number)
  if (!year || !month || !date) return ''
  const before = new Date(year, month - 1, date - days)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${before.getFullYear()}-${pad(before.getMonth() + 1)}-${pad(before.getDate())}`
}
