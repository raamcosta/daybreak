import { NO_INPUT_MS } from '../activity'
import type { Card } from '@shared/board'
import type { BoardStore } from '../store'
import type { Cards } from './cards'
import { isBoardApp, type Observation } from './context'
import { isMeetingCard } from './meetings'
import { clockTime, duration } from './text'
import type { Timeline } from './timeline'

/** Away this long, the card I was on before is not what I come back to. */
export const LONG_AWAY_MS = 60 * 60_000

export interface FocusDeps {
  store: BoardStore
  cards: Cards
  timeline: Timeline
  /** `focusSeconds`, read on each use. */
  focusMs(): number
  /** Only while I'm at the Mac. */
  active(): boolean
  /** Time since my last keyboard or mouse input. */
  idleMs(): number
  /** Cards with an agent working on them now. */
  agentCards(): Set<string>
  /** When the card's calendar meeting starts, or null when the calendar doesn't have it. */
  meetingStart(card: Card): number | null
}

interface Candidate {
  cardId: string | null
  obs: Observation | null
  since: number
  settled: boolean
  /** Waiting for input before it settles. */
  holdUntil?: number
}

/**
 * No input for this long holds Focus back. The Mac says I'm away only after
 * `awayMinutes` with no input, and dates it back, so the time before that
 * may already be away time.
 */
// The same as the input breaks the activity saves, so a replay can answer as the live board did.
export const FOCUS_IDLE_MS = NO_INPUT_MS
/** How often a held Focus looks for input again. */
export const IDLE_RECHECK_MS = 15_000

/**
 * The Focused lane: the card linked to what I'm on, once I've been on it for
 * `focusSeconds`. Only one card is focused; the one before goes to Waiting
 * for me ("Paused 14:20"), or back to Agents working if its agent still
 * works. When what I'm on has strong keys but no card, the card is made here,
 * so focus always has one. When it matches no card and has no keys to make
 * one, the focused card leaves too: Focused stays empty while the Board
 * doesn't know what I'm doing. Away and paused time leave it as it is, and so
 * does time in the Board's own windows. Nothing settles without recent input.
 */
export class Focus {
  private candidate: Candidate | null = null

  constructor(private readonly deps: FocusDeps) {}

  /** Call after my open span or its card changed. */
  refresh(): void {
    const span = this.deps.timeline.openSpan()
    const obs = this.deps.timeline.openObservation()
    if (!span || span.kind !== 'me' || (obs && isBoardApp(obs.context))) {
      this.candidate = null
      return
    }
    const current = this.candidate
    const sameCard = !!current?.cardId && current.cardId === span.cardId
    const sameNewThing =
      !!current && !current.cardId && !span.cardId && current.obs?.sig === obs?.sig
    if (current && (sameCard || sameNewThing)) {
      current.obs = obs
      return
    }
    this.candidate = { cardId: span.cardId, obs, since: span.start, settled: false }
  }

  /** The card that would take Focused, for the Board events window. */
  view(): { cardId: string | null; since: number; dueAt: number | null; settled: boolean } | null {
    const current = this.candidate
    if (!current) return null
    return {
      cardId: current.cardId,
      since: current.since,
      dueAt: this.dueAt(),
      settled: current.settled
    }
  }

  /** When `check` has work to do next, or null. */
  dueAt(): number | null {
    const current = this.candidate
    if (!current || current.settled) return null
    return Math.max(current.since + this.deps.focusMs(), current.holdUntil ?? 0)
  }

  check(now: number): void {
    const current = this.candidate
    const due = this.dueAt()
    if (!current || due === null || now < due || !this.deps.active()) return
    if (this.deps.idleMs() >= FOCUS_IDLE_MS) {
      current.holdUntil = now + IDLE_RECHECK_MS
      return
    }
    current.settled = true
    const { cards, timeline } = this.deps
    const span = timeline.openSpan()
    const obs = current.obs
    let card = current.cardId ? cards.get(current.cardId) : null
    if (!card) {
      if (!span) return
      const found = obs
        ? cards.find(obs.matchKeys, {
            branchKey: obs.branchKey,
            sessionKey: obs.sessionKey,
            prNumber: obs.prNumber
          })
        : null
      // A PR number alone may pick a card but never makes one.
      const known = !!obs && (obs.joinKeys.length > 0 || (!!found && !!obs.prNumber))
      // A thing I dismissed is not mine: being on it is like being on something with no card.
      if (!obs || !known || (!found && cards.dismissedFor(obs.joinKeys))) {
        const what = obs?.describe ?? 'on something with no card'
        this.displace(null, now, (agent) =>
          agent
            ? `Paused ${clockTime(now)}: you've been ${what}, and its agent is still working`
            : `Paused ${clockTime(now)}: you've been ${what}`
        )
        return
      }
      card =
        found ??
        cards.create(
          {
            title: obs.titleHint ?? obs.label,
            column: 'today',
            links: obs.joinKeys,
            label: obs.labelHint
          },
          { actor: 'rules', reason: `Created: you've been ${obs.describe}` }
        )
      timeline.setCard(span.id, card.id)
      current.cardId = card.id
    }
    // A meeting is Done whenever I'm not in it, so being back in it brings it back.
    if (card.column === 'done' && !isMeetingCard(card)) {
      const finished = card
      // Only a looser key (a ticket) tied this to finished work; a PR page of its own is new work.
      const fresh = obs?.joinKeys.filter((key) => !finished.links.includes(key)) ?? []
      if (!span || !obs || !fresh.some((key) => key.startsWith('pr:'))) {
        this.displace(null, now, (agent) =>
          agent
            ? `Paused ${clockTime(now)}: you've been on "${finished.title}", which is done, and its agent is still working`
            : `Paused ${clockTime(now)}: you've been on "${finished.title}", which is done`
        )
        return
      }
      card =
        cards.find(fresh, { branchKey: obs.branchKey, sessionKey: obs.sessionKey }) ??
        cards.create(
          {
            title: obs.titleHint ?? obs.label,
            column: 'today',
            links: obs.joinKeys,
            label: obs.labelHint
          },
          { actor: 'rules', reason: `Created: you've been ${obs.describe}` }
        )
      timeline.setCard(span.id, card.id)
      current.cardId = card.id
    }
    if (card.lane === 'focused' || card.locks.place) return

    const title = card.title
    this.displace(card, now, (agent) =>
      agent
        ? `Paused ${clockTime(now)}: you switched to "${title}", and its agent is still working`
        : `Paused ${clockTime(now)}: you switched to "${title}"`
    )
    cards.move(card, 'in_progress', 'focused', {
      actor: 'rules',
      reason: `Moved to Focused: you've been ${obs?.describe ?? 'on it'} for ${duration(now - current.since)}`
    })
  }

  /**
   * I or Claude moved this card to Focused: it is the focused card now, and the
   * one there before leaves. What I'm on takes focus back only after
   * `focusSeconds` more on it.
   */
  adopt(cardId: string, now: number, who: 'you' | 'claude'): void {
    const card = this.deps.cards.get(cardId)
    if (!card || card.lane !== 'focused') return
    const moved = `Paused ${clockTime(now)}: ${who === 'you' ? 'you' : 'the AI'} moved "${card.title}" to Focused`
    this.displace(card, now, (agent) =>
      agent ? `${moved}, and its agent is still working` : moved
    )
    const span = this.deps.timeline.openSpan()
    if (!span || span.kind !== 'me') return
    this.candidate = {
      cardId: span.cardId,
      obs: this.deps.timeline.openObservation(),
      since: now,
      settled: span.cardId === card.id
    }
  }

  /**
   * Back after a long time away (or on a new day), what I was on before is no
   * longer what I'm doing, so Focused empties until I settle on something.
   */
  cameBack(awaySince: number, now: number): void {
    const long = now - awaySince >= LONG_AWAY_MS
    if (!long && new Date(awaySince).toDateString() === new Date(now).toDateString()) return
    this.displace(null, now, (agent) =>
      agent
        ? `Paused ${clockTime(now)}: you were away, and its agent is still working`
        : `Paused ${clockTime(now)}: you were away`
    )
  }

  /**
   * Every other focused card (all of them for null) goes to Waiting for me,
   * or back to Agents working if its agent works. A meeting waits on nothing,
   * so it goes to Done, once it has started: before that, looking at its
   * invite is not having been in it.
   */
  private displace(focused: Card | null, now: number, reason: (agent: boolean) => string): void {
    const working = this.deps.agentCards()
    for (const other of this.deps.store.openCards()) {
      if (other.lane !== 'focused' || other.id === focused?.id) continue
      if (isMeetingCard(other)) {
        const start = this.deps.meetingStart(other)
        if (start !== null && now < start) {
          this.deps.cards.move(other, 'today', null, {
            actor: 'rules',
            reason: `Paused ${clockTime(now)}: the meeting starts at ${clockTime(start)}`
          })
          continue
        }
        this.deps.cards.move(other, 'done', null, {
          actor: 'rules',
          reason: 'Done: you left the meeting'
        })
        continue
      }
      const agent = working.has(other.id)
      this.deps.cards.move(other, 'in_progress', agent ? 'agents' : 'waiting_me', {
        actor: 'rules',
        reason: reason(agent)
      })
    }
  }
}
