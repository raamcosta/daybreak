import {
  PowerChange,
  boardDay,
  dayRange,
  type ActivityKind,
  type BoardEvent,
  type BoardSettings,
  type DayRecord,
  type Decision,
  type PowerMeeting,
  type SkippedDecision
} from '@shared/board'
import { BoardEngine } from '../engine/engine'
import { Cards } from '../engine/cards'
import { BoardStore } from '../store'
import type { Activity, Logger } from '../types'
import { DecisionPlayer } from './apply'
import { dayRecordOf } from './dayRecord'
import { ReplayClock } from './replayClock'

/** A run's Monday starts from a board saved this many days before it at most. */
const SEED_LOOKBACK_DAYS = 3
/** How much of what came before a run the engine gets to see, as after a restart. */
const CATCH_UP_MS = 12 * 60 * 60_000
/** Events read from the real store at a time. */
const READ_CHUNK = 500
/** Work done between two pauses. By time: a few hundred events can take a quarter of a second. */
const WORK_MS = 12

export interface ReplayResult {
  record: DayRecord
  skipped: SkippedDecision[]
}

export interface ReplayDeps {
  /** The real store. A replay only reads it. */
  source: BoardStore
  /** Today's settings: a replay uses today's rules, and they read these. */
  settings(): BoardSettings
  log: Logger
  /** Lets other work run now and then. Unset: never pauses. */
  pause?(): Promise<void>
}

interface Session {
  store: BoardStore
  clock: ReplayClock
  cards: Cards
  player: DecisionPlayer
  activity: ReplayActivity
  engine: BoardEngine | null
  /** The day being replayed now. */
  day: string
  /** The last row of the real event log read, and events read but not handled yet. */
  row: number
  ahead: BoardEvent[]
  exhausted: boolean
  /** When the last event handled happened, as the replay saw it (never going back). */
  lastTs: number
  decisions: Decision[]
  nextDecision: number
  /** Skipped decisions per day. */
  skipped: Map<string, SkippedDecision[]>
}

/** What the engine reads of my presence: the last power event says it. */
class ReplayActivity implements Activity {
  state: ActivityKind = 'active'
  since: number
  meeting: PowerMeeting | null = null
  private idleSince: number | null = null

  constructor(
    since: number,
    private readonly now: () => number
  ) {
    this.since = since
  }

  idleMs(): number {
    return this.idleSince === null ? 0 : Math.max(0, this.now() - this.idleSince)
  }

  onChange(): () => void {
    return () => {}
  }

  follow(event: BoardEvent): void {
    if (event.source !== 'power') return
    if (event.kind === 'idle') this.idleSince = event.ts
    if (event.kind === 'input') this.idleSince = null
    if (event.kind !== 'active' && event.kind !== 'away' && event.kind !== 'paused') return
    this.state = event.kind
    this.since = event.ts
    const parsed = PowerChange.safeParse(event.payload)
    this.meeting = event.kind === 'active' ? (parsed.data?.meeting ?? null) : null
  }
}

/**
 * Replays past days: the saved raw events go through today's engine (no
 * reasoner, so Claude is never asked) on a store in memory, and the decisions
 * I and Claude made are applied again at their times.
 *
 * Days follow on from each other in runs of up to a week, from a Monday: each
 * day starts from the board the replay of the day before ended with, as if
 * the app had restarted at midnight. A run's Monday starts from the board
 * saved just before it, so a replay never has to go back more than a week.
 * With no saved board there, the run starts from the Monday before, and so on
 * back to the first day with events. A day's replay is the same whichever day
 * was asked for first, so finished days are kept.
 */
export class Replayer {
  private session: (Session & { start: string }) | null = null
  private readonly done = new Map<string, ReplayResult>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: ReplayDeps) {}

  /** The first day a replay can show, or null when no events are kept. */
  firstDay(): string | null {
    const first = this.deps.source.firstEventTime()
    return first === null ? null : boardDay(first)
  }

  /**
   * The board at the end of `day` (or at `at`, within it), replayed with
   * today's rules. null when the day is before the first kept event.
   */
  replay(day: string, at?: number): Promise<ReplayResult | null> {
    const run = this.queue.then(() => this.run(day, at))
    this.queue = run.catch(() => {})
    return run
  }

  /** Forgets every replayed day, e.g. after the decision log was filled in. */
  forget(): void {
    this.done.clear()
    this.drop()
  }

  private drop(): void {
    this.session?.engine?.stop()
    this.session?.store.close()
    this.session = null
  }

  private async run(day: string, at?: number): Promise<ReplayResult | null> {
    const first = this.firstDay()
    if (!first || day < first) return null
    const { end } = dayRange(day)
    const until = at === undefined ? undefined : Math.min(at, end - 1)
    if (until === undefined) {
      const cached = this.done.get(day)
      if (cached) return cached
    }
    const start = this.runStart(day, first)
    let session = this.session
    if (
      !session ||
      session.start !== start.day ||
      session.day > day ||
      (until !== undefined && session.day === day && session.clock.now() > until)
    ) {
      this.drop()
      session = { ...(await this.start(start.day, start.seed)), start: start.day }
      this.session = session
    }
    for (;;) {
      if (session.day === day) {
        await this.handleUntil(session, until ?? end - 1)
        if (until !== undefined) {
          return {
            record: dayRecordOf(session.store, day, until),
            skipped: session.skipped.get(day) ?? []
          }
        }
        return this.finishDay(session)
      }
      await this.handleUntil(session, dayRange(session.day).end - 1)
      this.finishDay(session)
      this.nextDay(session)
    }
  }

  /** Where the run that holds `day` starts, and the saved board it starts from. */
  private runStart(day: string, first: string): { day: string; seed: DayRecord | null } {
    const saved = new Set(this.deps.source.recordedDays())
    const seedBefore = (start: string): DayRecord | null => {
      for (let back = 1; back <= SEED_LOOKBACK_DAYS; back++) {
        const before = addDays(start, -back)
        if (saved.has(before)) return this.deps.source.dayRecord(before)
      }
      return null
    }
    for (let monday = mondayOf(day); monday > first; monday = addDays(monday, -7)) {
      const seed = seedBefore(monday)
      if (seed) return { day: monday, seed }
    }
    return { day: first, seed: seedBefore(first) }
  }

  private async start(first: string, seed: DayRecord | null): Promise<Session> {
    const { source } = this.deps
    const start = dayRange(first).start
    const clock = new ReplayClock(start)
    const store = BoardStore.memory(() => clock.now())
    // Topics first: the seed's cards point at them.
    for (const topic of seed?.topics ?? []) store.importTopic(topic)
    seed?.cards
      .filter((card) => card.column !== 'done')
      .forEach((card, index) => store.importCard(card, card.createdAt + index))
    const decisions = source.decisionsBetween(start, Number.MAX_SAFE_INTEGER)
    const knownIds = new Set<string>()
    for (const decision of decisions) {
      knownIds.add(decision.cardId)
      if (decision.change.op === 'merge') knownIds.add(decision.change.intoId)
      if (decision.change.op === 'place' && decision.change.beforeId) {
        knownIds.add(decision.change.beforeId)
      }
    }
    const cards = new Cards(store, this.deps.log)
    const session: Session = {
      store,
      clock,
      cards,
      activity: new ReplayActivity(start, () => clock.now()),
      engine: null,
      day: first,
      row: 0,
      ahead: [],
      exhausted: false,
      lastTs: 0,
      decisions,
      nextDecision: 0,
      skipped: new Map(),
      player: new DecisionPlayer(
        {
          store,
          cards,
          focused: (cardId, who) => this.session?.engine?.focused(cardId, who)
        },
        knownIds
      )
    }
    await this.catchUp(session, start)
    session.engine = this.makeEngine(session)
    return session
  }

  /**
   * Skips the events before the run starts, but keeps the last hours of them
   * in the store, so the engine knows the app, pane and branches it starts in.
   */
  private async catchUp(session: Session, start: number): Promise<void> {
    let since = performance.now()
    for (;;) {
      const next = this.peek(session)
      if (!next) break
      const ts = Math.max(session.lastTs, next.ts)
      if (ts >= start) break
      session.ahead.shift()
      session.lastTs = ts
      if (ts >= start - CATCH_UP_MS) {
        for (const event of session.store.appendEvents([next])) session.activity.follow(event)
      } else {
        session.activity.follow(next)
      }
      if (this.deps.pause && performance.now() - since >= WORK_MS) {
        await this.deps.pause()
        since = performance.now()
      }
    }
    session.lastTs = Math.max(session.lastTs, start)
  }

  private makeEngine(session: Session): BoardEngine {
    return new BoardEngine(
      {
        store: session.store,
        activity: session.activity,
        settings: () => this.deps.settings(),
        onSettingsChange: () => () => {},
        changed: () => {},
        log: this.deps.log,
        clock: session.clock
      },
      {}
    )
  }

  /** Handles every event and decision up to and including `until`, and fires the timers on the way. */
  private async handleUntil(session: Session, until: number): Promise<void> {
    let since = performance.now()
    for (;;) {
      const next = this.peek(session)
      const ts = next ? Math.max(session.lastTs, next.ts) : Infinity
      if (ts > until) break
      // Events stored together at one time were one batch for the live engine too.
      const batch: BoardEvent[] = []
      for (
        let event = next;
        event && Math.max(session.lastTs, event.ts) === ts;
        event = this.peek(session)
      ) {
        batch.push(session.ahead.shift() as BoardEvent)
      }
      this.decideUntil(session, ts - 1)
      session.clock.advanceTo(ts)
      session.lastTs = ts
      const stored = session.store.appendEvents(batch)
      for (const event of stored) session.activity.follow(event)
      if (stored.length > 0) session.engine?.handle(stored)
      if (this.deps.pause && performance.now() - since >= WORK_MS) {
        await this.deps.pause()
        since = performance.now()
      }
    }
    this.decideUntil(session, until)
    session.clock.advanceTo(until)
  }

  private decideUntil(session: Session, until: number): void {
    for (;;) {
      const decision = session.decisions[session.nextDecision]
      if (!decision || decision.ts > until) return
      session.nextDecision++
      session.clock.advanceTo(decision.ts)
      const before = session.player.skipped.length
      session.store.transaction(() => session.player.apply(decision))
      const missed = session.player.skipped.slice(before)
      if (missed.length > 0) {
        const day = boardDay(decision.ts)
        session.skipped.set(day, [...(session.skipped.get(day) ?? []), ...missed])
      }
    }
  }

  private peek(session: Session): BoardEvent | undefined {
    if (session.ahead.length === 0 && !session.exhausted) {
      const rows = this.deps.source.eventsInStoredOrder(session.row, READ_CHUNK)
      if (rows.length < READ_CHUNK) session.exhausted = true
      const last = rows.at(-1)
      if (last) session.row = last.row
      session.ahead.push(...rows.map((each) => each.event))
    }
    return session.ahead[0]
  }

  private finishDay(session: Session): ReplayResult {
    const { end } = dayRange(session.day)
    const result = {
      record: dayRecordOf(session.store, session.day, end - 1),
      skipped: session.skipped.get(session.day) ?? []
    }
    this.done.set(session.day, result)
    return result
  }

  private nextDay(session: Session): void {
    const { end } = dayRange(session.day)
    session.engine?.stop()
    session.clock.advanceTo(end)
    session.day = boardDay(end)
    session.engine = this.makeEngine(session)
  }
}

function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number)
  return boardDay(new Date(year, month - 1, date + days).getTime())
}

function mondayOf(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  const weekday = new Date(year, month - 1, date).getDay()
  return addDays(day, -((weekday + 6) % 7))
}
