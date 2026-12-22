import { z } from 'zod'
import {
  PowerChange,
  boardDay,
  dayRange,
  type ActivityKind,
  type BoardEvent,
  type BoardThinking,
  type Card,
  type Context,
  type PowerMeeting,
  type ThinkingCard,
  type AskProposal,
  type AskResult,
  type HerdrPaneInfo
} from '@shared/board'
import type { HerdrBackend } from '@shared/settings'
import type { Engine, EngineContext } from '../types'
import { Agenda } from '../agenda'
import { Cards, keyName } from './cards'
import { ContextTracker, inMeeting, isBoardApp, payloadOf } from './context'
import { FOCUS_IDLE_MS, Focus, IDLE_RECHECK_MS } from './focus'
import { Goals } from './goals'
import { meetingDay } from './meetings'
import { Placer, type HerdrPlace } from './placer'
import { Reasoner, UNLINKED_SPAN_MS, type ReasonerOptions } from './reasoner'
import { Rules } from './rules'
import { TicketPrefixes } from './tickets'
import { AWAY, PAUSED, Timeline, type Presence, type TimelineChange } from './timeline'

/** The `getMeta` key for the last time the engine was known to run. */
export const ENGINE_SEEN_KEY = 'engineSeen'
/** How often the engine notes that it is still running. */
export const HEARTBEAT_MS = 30_000
/** Open spans older than this gap were left by a crash or a quit: they end at the last heartbeat. */
export const STALE_MS = 2 * 60_000
/** The shortest wait between two ticks, so a due time that can't be acted on never spins. */
export const MIN_TICK_MS = 1000
/** A stretch this short with no card takes the card of a nearby stretch in the same place. */
export const SHORT_SPAN_MS = 5 * 60_000
/** How close that nearby stretch must be. */
export const NEIGHBOUR_GAP_MS = 5 * 60_000
/** Long enough that I'm really on something new, not passing through it. */
export const NEW_THING_REASON_MS = 30_000
/** How far back short stretches are looked at. */
const NEIGHBOUR_LOOKBACK_MS = 60 * 60_000
/** How far back the engine reads events on start, to know the app, pane and branches again. */
const REPLAY_MS = 12 * 60 * 60_000
/** At most this many of the newest events are read again on start. */
const REPLAY_EVENTS = 10_000

export interface EngineOptions {
  /** Unset: no reasoner (browser mode, and tests that don't need it). */
  reasoner?: ReasonerOptions
  /** Which herdr runs, so the right app counts as the terminal. Unset: the TUI, in Ghostty. */
  herdrBackend?: () => HerdrBackend
}

/**
 * The real engine. For each event, in order:
 * 1. a pending switch that has lasted `foldSeconds` becomes a span,
 * 2. the context tracker takes the event in, and the rules act on it,
 * 3. the timeline sees what I'm on now, and a new span finds its card.
 * After each batch (and on its own timer) the Focused lane is checked, and
 * the reasoner is asked to run when something needs judgement.
 */
export class BoardEngine implements Engine {
  private readonly tickets: TicketPrefixes
  private readonly tracker: ContextTracker
  private readonly timeline: Timeline
  private readonly cards: Cards
  private readonly focus: Focus
  private readonly rules: Rules
  private readonly goals: Goals
  private readonly reasoner: Reasoner | null
  private readonly placer: Placer
  private readonly agenda = new Agenda()
  private activity: ActivityKind
  /** The calendar meeting I'm in with no input, from the latest power event. */
  private meeting: PowerMeeting | null
  private awaySince: number | null = null
  private wakeTimer: unknown
  private readonly heartbeat: unknown
  private readonly unsubscribe: () => void
  /** Unlinked spans already handed to the reasoner. */
  private readonly asked = new Set<string>()
  /** The unlinked check waits for input until then. */
  private unlinkedHold = 0
  private stopped = false

  constructor(
    private readonly ctx: EngineContext,
    options: EngineOptions
  ) {
    const { store, clock, log } = ctx
    this.activity = ctx.activity.state
    this.meeting = ctx.activity.meeting ?? null
    this.tickets = new TicketPrefixes(store, () => ctx.settings())
    this.tracker = new ContextTracker(this.tickets, options.herdrBackend)
    this.timeline = new Timeline(store, () => ctx.settings().foldSeconds * 1000)
    this.cards = new Cards(store, log)
    this.rules = new Rules({
      store,
      cards: this.cards,
      timeline: this.timeline,
      tracker: this.tracker,
      tickets: this.tickets,
      now: () => clock.now(),
      lookingAt: (paneId) =>
        this.activity === 'active' && this.timeline.openObservation()?.paneId === paneId,
      reason: (at) => this.reasoner?.request(at)
    })
    this.focus = new Focus({
      store,
      cards: this.cards,
      timeline: this.timeline,
      focusMs: () => ctx.settings().focusSeconds * 1000,
      active: () => this.activity === 'active',
      idleMs: () => this.idleMs(),
      agentCards: () => this.rules.agentCards(),
      meetingStart: (card) => this.agenda.startOf(card.links)
    })
    this.goals = new Goals(store, this.cards, this.tickets, () => clock.now())
    this.placer = new Placer({
      store,
      panes: () => this.panes(),
      run: (prompt, model) => {
        if (!this.reasoner) throw new Error('The AI is not set up in this Board')
        return this.reasoner.quick(prompt, 'place', model)
      }
    })
    this.reasoner = options.reasoner
      ? new Reasoner({
          store,
          cards: this.cards,
          clock,
          log,
          settings: () => ctx.settings(),
          active: () => this.activity === 'active',
          // Claude may have linked the span I'm on; focus and timers follow at once.
          changed: () => {
            this.focus.refresh()
            this.tick()
          },
          observation: () => this.timeline.openObservation(),
          focused: (cardId) => this.focus.adopt(cardId, clock.now(), 'claude'),
          placer: this.placer,
          options: options.reasoner
        })
      : null

    try {
      store.transaction(() => this.restore())
    } catch (error) {
      log.error('Could not pick up where the engine left off', error)
    }
    this.reasoner?.resume((keys) => this.tickets.keep(keys))
    this.heartbeat = clock.setInterval(() => this.beat(), HEARTBEAT_MS)
    this.unsubscribe = ctx.onSettingsChange(() => this.settingsChanged())
    this.tick()
  }

  inspect(): BoardThinking {
    const { store, clock } = this.ctx
    const span = this.timeline.openSpan()
    const obs = this.timeline.openObservation()
    const focus = this.focus.view()
    const sessionId = obs?.context.herdr?.session ?? null
    const cardOf = (id: string | null): ThinkingCard | null => {
      const card = id ? this.cards.get(id) : null
      return card ? thinkingCard(card) : null
    }
    const focused = store.openCards().find((card) => card.lane === 'focused')
    return {
      at: clock.now(),
      activity: { state: this.activity, since: this.ctx.activity.since },
      span: span && {
        id: span.id,
        kind: span.kind,
        label: span.label,
        start: span.start,
        card: cardOf(span.cardId)
      },
      observation: obs && {
        kind: obs.kind,
        label: obs.label,
        describe: obs.describe,
        context: obs.context,
        matchKeys: obs.matchKeys,
        joinKeys: obs.joinKeys,
        branchKey: obs.branchKey,
        sessionKey: obs.sessionKey,
        titleHint: obs.titleHint
      },
      pending: this.timeline.pendingView(),
      focus: focus && {
        card: cardOf(focus.cardId),
        since: focus.since,
        dueAt: focus.dueAt,
        settled: focus.settled
      },
      focused: focused ? thinkingCard(focused) : null,
      session: sessionId ? this.tracker.session(sessionId) : null
    }
  }

  handle(events: BoardEvent[]): void {
    if (this.stopped) return
    const { store, log } = this.ctx
    store.transaction(() => {
      for (const event of events) {
        try {
          this.process(event)
        } catch (error) {
          log.error(`Could not handle the ${event.source} ${event.kind} event ${event.id}`, error)
        }
      }
      // Window and power events never make cards, so only other batches can bring a goal's work.
      if (events.some((event) => event.source !== 'mac' && event.source !== 'power')) {
        try {
          this.goals.rejoin()
        } catch (error) {
          log.error('Could not join the journal goals to their work', error)
        }
      }
    })
    this.tick()
  }

  focused(cardId: string, who: 'you' | 'claude' = 'you'): void {
    if (this.stopped) return
    const { store, clock, log } = this.ctx
    try {
      store.transaction(() => this.focus.adopt(cardId, clock.now(), who))
    } catch (error) {
      log.error('Could not focus the card you moved', error)
    }
    this.tick()
  }

  hurry(untilMs: number): void {
    if (this.stopped) return
    this.reasoner?.hurry(untilMs)
  }

  ask(request: { cardId: string | null; text: string }): Promise<AskProposal> {
    if (!this.reasoner) throw new Error('The AI is not set up in this Board')
    return this.reasoner.ask(request)
  }

  applyAsk(id: string): AskResult {
    if (!this.reasoner) throw new Error('The AI is not set up in this Board')
    return this.reasoner.applyAsk(id)
  }

  panes(): HerdrPaneInfo[] {
    return [...this.tracker.panes.values()].map((pane) => pane.info)
  }

  placeOf(cardId: string): HerdrPlace | null {
    return this.placer.placeOf(cardId)
  }

  async placeNow(cardId: string): Promise<HerdrPlace> {
    const card = this.ctx.store.getCard(cardId)
    if (!card) throw new Error('That card is not on the board any more')
    return this.placer.placeNow(card)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.beat()
    this.unsubscribe()
    this.reasoner?.stop()
    if (this.wakeTimer !== undefined) this.ctx.clock.clearTimeout(this.wakeTimer)
    this.ctx.clock.clearInterval(this.heartbeat)
  }

  // ---------- Each event ----------

  private process(raw: BoardEvent): void {
    this.ctx.store.setIdAnchor(raw.id)
    this.tickets.learnFrom(raw)
    const event = { ...raw, keys: this.tickets.keep(raw.keys) }
    this.apply(this.timeline.settle(event.ts))
    if (event.source === 'power') {
      this.powerChanged(event)
      return
    }
    this.agenda.apply(event)
    const mayChangeContext = this.tracker.apply(event)
    this.rules.handle(event)
    this.goals.handle(event)
    this.reasoner?.collect(event)
    if (mayChangeContext) this.observe(event.ts)
  }

  private powerChanged(event: BoardEvent): void {
    const state = activityKindOf(event.kind)
    if (!state) return
    const before = this.activity
    this.activity = state
    this.meeting = state === 'active' ? (payloadOf(PowerChange, event)?.meeting ?? null) : null
    if (state === 'away' && before !== 'away') this.awaySince = event.ts
    if (state === 'away' && payloadOf(PowerChange, event)?.reason === 'sleep')
      this.timeline.sleep(event.ts)
    else if (state !== 'away') this.timeline.wake(event.ts)
    if (state === 'active' && this.awaySince !== null) {
      this.focus.cameBack(this.awaySince, event.ts)
      this.awaySince = null
    }
    if (state === 'paused') {
      // While paused no herdr events come, so nothing is known about the agents.
      for (const paneId of this.timeline.workingPanes())
        this.timeline.agentStopped(paneId, event.ts)
    }
    this.observe(event.ts)
    if (before !== 'active' && state === 'active') this.reasoner?.poke()
  }

  private presence(): Presence | null {
    if (this.activity === 'paused') return PAUSED
    if (this.activity === 'away') return AWAY
    const tracked = this.tracker.observe(this.ctx.settings())
    const obs = this.meeting ? inMeeting(this.meeting, tracked) : tracked
    return obs ? { kind: obs.kind, sig: obs.sig, obs } : null
  }

  private observe(ts: number): void {
    this.apply(this.timeline.observe(this.presence(), ts))
  }

  /** A new or changed span of mine finds its card, and the card gains the context's keys. */
  private apply(change: TimelineChange): void {
    const span = change.opened ?? change.updated
    if (!span) return
    const obs = this.timeline.openObservation()
    if (span.kind === 'me' && obs) {
      let cardId = span.cardId
      if (!cardId) {
        cardId =
          this.cards.find(obs.matchKeys, {
            branchKey: obs.branchKey,
            sessionKey: obs.sessionKey,
            includeDone: true,
            prNumber: obs.prNumber
          })?.id ?? null
        if (cardId) this.timeline.setCard(span.id, cardId)
      }
      const card = cardId ? this.cards.get(cardId) : null
      if (card && card.column !== 'done') {
        const fresh = obs.joinKeys.filter((key) => !card.links.includes(key))
        if (fresh.length > 0) {
          const kept = this.cards.link(card.id, fresh, {
            actor: 'rules',
            reason: `Linked ${fresh.map(keyName).join(', ')}: you were on it ${obs.describe}`
          })
          if (kept && kept.id !== card.id) this.timeline.setCard(span.id, kept.id)
        }
      }
    }
    this.focus.refresh()
  }

  // ---------- Timers ----------

  /** Does what is due now, then sets the timer for what is due next. */
  private tick(): void {
    if (this.stopped) return
    const { clock, log } = this.ctx
    const now = clock.now()
    try {
      this.ctx.store.transaction(() => {
        this.apply(this.timeline.settle(now))
        this.relinkOpenSpan()
        this.linkShortSpans(now)
        this.focus.check(now)
        this.checkUnlinked(now)
      })
    } catch (error) {
      log.error('The engine could not catch up', error)
    }
    this.ctx.changed()
    if (this.wakeTimer !== undefined) clock.clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    // Focus and the unlinked check only act while I'm active; a power event ticks again.
    const active = this.activity === 'active'
    const due = [
      this.timeline.dueAt(),
      active ? this.focus.dueAt() : null,
      active ? this.unlinkedDueAt() : null
    ].filter((at): at is number => at !== null)
    if (due.length === 0) return
    const wait = Math.max(Math.min(...due) - now, MIN_TICK_MS)
    this.wakeTimer = clock.setTimeout(() => {
      this.wakeTimer = undefined
      this.tick()
    }, wait)
  }

  /** A card made after my span started (a PR, an agent) may have the span's keys now. */
  private relinkOpenSpan(): void {
    const span = this.timeline.openSpan()
    const obs = this.timeline.openObservation()
    if (!span || span.kind !== 'me' || !obs) return
    const card = span.cardId ? this.cards.get(span.cardId) : null
    if (card) return
    const found = this.cards.find(obs.matchKeys, {
      branchKey: obs.branchKey,
      sessionKey: obs.sessionKey,
      includeDone: true,
      prNumber: obs.prNumber
    })
    if (found) {
      this.timeline.setCard(span.id, found.id)
      this.focus.refresh()
    }
  }

  /**
   * A short stretch with no card, between stretches in the same window that have one
   * (a minute in the file, a look at Discord, back to the file), was the same work.
   */
  private linkShortSpans(now: number): void {
    const { store } = this.ctx
    const mine = store
      .spansBetween(now - NEIGHBOUR_LOOKBACK_MS, now + 1)
      .filter((span) => span.kind === 'me')
    for (const span of mine) {
      const end = span.end
      if (span.cardId || end === null || end - span.start > SHORT_SPAN_MS) continue
      if (store.isKeptOff(span.id)) continue
      const sig = placeSig(span.context)
      if (!sig) continue
      const near = mine.filter(
        (other) =>
          other.cardId &&
          other.id !== span.id &&
          placeSig(other.context) === sig &&
          other.start - end <= NEIGHBOUR_GAP_MS &&
          span.start - (other.end ?? now) <= NEIGHBOUR_GAP_MS
      )
      const cardIds = new Set(near.map((other) => other.cardId))
      const [cardId] = cardIds
      if (cardIds.size === 1 && cardId) store.updateSpan(span.id, { cardId })
    }
  }

  /**
   * When to ask Claude about what I'm on: soon when it is something no card
   * has (it may be what an ask or another card is about, which only Claude can
   * tell), later when it is just time with no card.
   */
  private unlinkedDueAt(): number | null {
    if (!this.reasoner) return null
    const span = this.timeline.openSpan()
    if (!span || span.kind !== 'me' || this.asked.has(span.id)) return null
    if (isBoardApp(span.context)) return null
    const unseen = this.timeline
      .openObservation()
      ?.joinKeys.some(
        (key) => this.ctx.store.cardsWithKey(key).length === 0 && !this.cards.dismissedFor([key])
      )
    if (unseen) return Math.max(span.start + NEW_THING_REASON_MS, this.unlinkedHold)
    if (span.cardId) return null
    return Math.max(span.start + UNLINKED_SPAN_MS, this.unlinkedHold)
  }

  /** Sitting still in a meeting is still being in it, so it never holds anything back. */
  private idleMs(): number {
    if (this.meeting) return 0
    return this.ctx.activity.idleMs?.() ?? 0
  }

  private checkUnlinked(now: number): void {
    const due = this.unlinkedDueAt()
    const span = this.timeline.openSpan()
    if (due === null || !span || now < due || this.activity !== 'active') return
    if (this.idleMs() >= FOCUS_IDLE_MS) {
      this.unlinkedHold = now + IDLE_RECHECK_MS
      return
    }
    this.asked.add(span.id)
    this.reasoner?.request(now)
  }

  private beat(): void {
    try {
      this.ctx.store.setMeta(ENGINE_SEEN_KEY, this.ctx.clock.now())
    } catch (error) {
      this.ctx.log.warn('Could not note the heartbeat', error)
    }
    try {
      this.ctx.store.transaction(() => this.endPastMeetings(this.ctx.clock.now()))
    } catch (error) {
      this.ctx.log.warn('Could not close past meetings', error)
    }
  }

  /** A meeting still open from an earlier day (I left for the night in it) is over. */
  private endPastMeetings(now: number): void {
    const today = boardDay(now)
    for (const card of this.ctx.store.openCards()) {
      const day = meetingDay(card)
      if (!day || day >= today) continue
      this.cards.move(card, 'done', null, {
        actor: 'rules',
        fact: true,
        reason: `Done: the meeting was on ${day}`
      })
    }
  }

  private settingsChanged(): void {
    if (this.stopped) return
    this.ctx.store.transaction(() => this.observe(this.ctx.clock.now()))
    this.tick()
  }

  // ---------- Start ----------

  /**
   * Picks up after a restart. The tracker reads the recent events again. Spans
   * left open by a crash or a quit end at the last heartbeat when it is old;
   * after a quick restart they stay open and go on.
   */
  private restore(): void {
    const { store, clock } = this.ctx
    const now = clock.now()
    for (const event of store.latestEventsSince(now - REPLAY_MS, REPLAY_EVENTS)) {
      if (event.source !== 'power') this.tracker.apply(event)
    }
    // My GitHub login, for telling my pull requests from ones I review, may be in an older event.
    const myPr = store.eventsWithField('github', 'pr', 'isMine', 1, 1)[0]
    if (myPr) this.tracker.apply(myPr)
    // The journal sends its goals once per change, so the latest of today may predate this start.
    const journal = store.latestEvent('journal', 'goals', dayRange(boardDay(now)).start)
    if (journal) {
      store.setIdAnchor(journal.id)
      this.goals.handle(journal)
    }
    const agenda = store.latestEvent('calendar', 'agenda', dayRange(boardDay(now)).start)
    if (agenda) this.agenda.apply(agenda)
    const seen = store.getMeta(ENGINE_SEEN_KEY, z.number())
    const open = store.openSpans()
    const stale = seen !== null && now - seen > STALE_MS
    const mine = open.filter((span) => span.kind !== 'agent')
    const last = mine.at(-1)
    for (const span of open) {
      const ownEnd = stale
        ? (seen ?? now)
        : span === last || span.kind === 'agent'
          ? null
          : (last?.start ?? now)
      if (ownEnd !== null) store.closeSpan(span.id, Math.max(ownEnd, span.start))
    }
    if (!stale) {
      for (const span of open) {
        const paneId = span.context?.herdr?.pane
        if (span.kind === 'agent' && paneId) this.timeline.adoptAgent(paneId, span.id)
      }
      if (last) {
        const presence = this.presence()
        const same =
          presence &&
          presence.kind === last.kind &&
          sameContext(presence.obs?.context ?? null, last.context)
        this.timeline.adopt(
          last,
          same ? presence.sig : `adopted:${last.id}`,
          same ? presence.obs : null
        )
        this.focus.refresh()
      }
    }
    // Paused or away from the start: no power event says so, so the span starts here.
    if (this.activity !== 'active') this.observe(now)
  }
}

function thinkingCard(card: Card): ThinkingCard {
  return { id: card.id, title: card.title, column: card.column, lane: card.lane }
}

function activityKindOf(kind: string): ActivityKind | null {
  return kind === 'active' || kind === 'away' || kind === 'paused' ? kind : null
}

/**
 * Where I was, precisely enough to say two stretches were the same work: the app with
 * its window, herdr pane or tab. Null when only the app is known, or for the Board itself.
 */
function placeSig(context: Context | null): string | null {
  if (!context?.app || context.private || isBoardApp(context)) return null
  const { windowTitle, herdr, chrome, repo } = context
  if (!windowTitle && !herdr && !chrome) return null
  return JSON.stringify([
    context.app.bundleId,
    windowTitle,
    herdr?.pane ?? null,
    herdr?.session ?? null,
    chrome?.url ?? null,
    repo
  ])
}

function sameContext(a: Context | null, b: Context | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
