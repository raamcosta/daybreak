import type { Context, ContextInput, Span, SpanKind } from '@shared/board'
import type { BoardStore } from '../store'
import type { Observation } from './context'

/** What I'm doing: on something (`me` or `private`), away, or paused. */
export type Presence =
  | { kind: 'me' | 'private'; sig: string; obs: Observation }
  | { kind: 'away' | 'paused'; sig: 'away' | 'paused'; obs: null }

export const AWAY: Presence = { kind: 'away', sig: 'away', obs: null }
export const PAUSED: Presence = { kind: 'paused', sig: 'paused', obs: null }

/** What changed in my open span after an observation. */
export interface TimelineChange {
  /** A new span of mine started. */
  opened?: Span
  /** The open span's context or label changed, but it is still the same thing. */
  updated?: Span
}

interface Current {
  id: string
  sig: string
  kind: SpanKind
  start: number
  obs: Observation | null
}

/**
 * My spans and the agents' spans, written to the store as they happen.
 *
 * A switch to something new only becomes a span once I've stayed on it for
 * `foldMs`. Until then it is pending, and a switch back (or on to something
 * else) folds its time into the span I was on. Pausing never folds: it is
 * something I chose.
 */
export class Timeline {
  private current: Current | null = null
  private pending: { presence: Presence; since: number } | null = null
  /** Open agent spans, by herdr pane. While asleep, the spans that sleep closed. */
  private readonly agents = new Map<string, string>()
  /** Agents herdr said started while the Mac slept; their spans open on wake. */
  private readonly startedAsleep = new Map<
    string,
    { context: ContextInput; label: string; cardId: string | null }
  >()
  private asleepSince: number | null = null

  constructor(
    private readonly store: BoardStore,
    private readonly foldMs: () => number
  ) {}

  /** The open span of mine, as the store has it. */
  openSpan(): Span | null {
    return this.current ? this.store.getSpan(this.current.id) : null
  }

  /** The observation behind the open span of mine, when it is `me` or `private`. */
  openObservation(): Observation | null {
    return this.current?.obs ?? null
  }

  /** A switch that is not a span yet, and when it becomes one; for the Board events window. */
  pendingView(): { kind: SpanKind; label: string; since: number; foldsAt: number } | null {
    const pending = this.pending
    if (!pending) return null
    const { presence, since } = pending
    const label = presence.obs?.label ?? (presence.kind === 'away' ? 'Away' : 'Paused')
    const foldsAt = presence.kind === 'paused' ? since : since + this.foldMs()
    return { kind: presence.kind, label, since, foldsAt }
  }

  /** The signature of the open span, or null when none is open. */
  openSig(): string | null {
    return this.current?.sig ?? null
  }

  /** Takes over a span that was open when the app stopped. */
  adopt(span: Span, sig: string, obs: Observation | null): void {
    this.current = { id: span.id, sig, kind: span.kind, start: span.start, obs }
  }

  adoptAgent(paneId: string, spanId: string): void {
    this.agents.set(paneId, spanId)
  }

  /** What I'm on changed (or may have). `presence` null: not known yet, so nothing changes. */
  observe(presence: Presence | null, ts: number): TimelineChange {
    if (!presence) return {}
    const current = this.current
    if (!current) {
      this.pending = null
      return { opened: this.open(presence, ts) }
    }
    if (presence.sig === current.sig) {
      this.pending = null
      return { updated: this.refresh(current, presence) ?? undefined }
    }
    if (ts <= current.start) {
      // Several inputs report the same moment (app focus, then the herdr pane): one span.
      this.pending = null
      current.sig = presence.sig
      current.kind = presence.kind
      const span = this.store.updateSpan(current.id, {
        kind: presence.kind,
        context: presence.obs?.context ?? null,
        label: presence.obs?.label ?? labelOf(presence.kind),
        cardId: null
      })
      current.obs = presence.obs
      return { updated: span ?? undefined }
    }
    const since = Math.max(
      this.pending?.presence.sig === presence.sig ? this.pending.since : ts,
      current.start
    )
    this.pending = { presence, since }
    if (presence.kind === 'paused') return this.settle(Number.POSITIVE_INFINITY)
    return {}
  }

  /** Starts the pending span if it has lasted `foldMs` by `now`. */
  settle(now: number): TimelineChange {
    const pending = this.pending
    if (!pending) return {}
    const due = pending.presence.kind === 'paused' ? pending.since : pending.since + this.foldMs()
    if (now < due) return {}
    this.pending = null
    if (this.current) this.store.closeSpan(this.current.id, pending.since)
    return { opened: this.open(pending.presence, pending.since) }
  }

  /** When `settle` will next start a span, or null. */
  dueAt(): number | null {
    return this.pending ? this.pending.since + this.foldMs() : null
  }

  /** Ends every open span at `at`, e.g. one left open by a crash. */
  closeAll(at: number): void {
    if (this.current) this.store.closeSpan(this.current.id, Math.max(at, this.current.start))
    for (const spanId of this.agents.values()) {
      const span = this.store.getSpan(spanId)
      if (span) this.store.closeSpan(spanId, Math.max(at, span.start))
    }
    this.current = null
    this.pending = null
    this.agents.clear()
    this.startedAsleep.clear()
    this.asleepSince = null
  }

  setCard(spanId: string, cardId: string | null): Span | null {
    return this.store.updateSpan(spanId, { cardId })
  }

  // ---------- Agents ----------

  agentSpan(paneId: string): Span | null {
    const id = this.agents.get(paneId)
    return id ? this.store.getSpan(id) : null
  }

  /** Panes whose agent is working, as herdr last said. */
  workingPanes(): string[] {
    return [...this.agents.keys(), ...this.startedAsleep.keys()]
  }

  // herdr keeps saying "working" while the Mac sleeps, and its brief dark wakes
  // send status changes, but nothing runs, so none of it is agent time.
  /** The Mac went to sleep: every agent span ends here. */
  sleep(ts: number): void {
    if (this.asleepSince !== null) return
    this.asleepSince = ts
    for (const spanId of this.agents.values()) {
      const span = this.store.getSpan(spanId)
      if (span && span.end === null) this.store.closeSpan(spanId, Math.max(ts, span.start))
    }
  }

  /** The Mac woke: agents still working get a new span from here. */
  wake(ts: number): void {
    if (this.asleepSince === null) return
    this.asleepSince = null
    for (const [paneId, spanId] of [...this.agents]) {
      const span = this.store.getSpan(spanId)
      if (!span) {
        this.agents.delete(paneId)
        continue
      }
      const next = this.store.insertSpan({
        start: ts,
        kind: 'agent',
        context: span.context,
        label: span.label,
        cardId: span.cardId
      })
      this.agents.set(paneId, next.id)
    }
    for (const [paneId, started] of this.startedAsleep) {
      const span = this.store.insertSpan({ start: ts, kind: 'agent', ...started })
      this.agents.set(paneId, span.id)
    }
    this.startedAsleep.clear()
  }

  /** Starts an agent span for the pane, unless one is open. Returns the open one. */
  agentStarted(
    paneId: string,
    ts: number,
    context: ContextInput,
    label: string,
    cardId: string | null
  ): Span | null {
    const open = this.agentSpan(paneId)
    if (open) return open
    if (this.asleepSince !== null) {
      this.startedAsleep.set(paneId, { context, label, cardId })
      return null
    }
    const span = this.store.insertSpan({ start: ts, kind: 'agent', context, label, cardId })
    this.agents.set(paneId, span.id)
    return span
  }

  /** Ends the pane's agent span. Returns it, or null when none was open. */
  agentStopped(paneId: string, ts: number): Span | null {
    const open = this.agentSpan(paneId)
    this.agents.delete(paneId)
    this.startedAsleep.delete(paneId)
    if (!open) return null
    if (open.end !== null) return open
    return this.store.closeSpan(open.id, Math.max(ts, open.start))
  }

  private open(presence: Presence, start: number): Span {
    const obs = presence.obs
    const span = this.store.insertSpan({
      start,
      kind: presence.kind,
      context: obs?.context ?? null,
      label: obs?.label ?? labelOf(presence.kind),
      cardId: null
    })
    this.current = { id: span.id, sig: presence.sig, kind: presence.kind, start, obs }
    return span
  }

  private refresh(current: Current, presence: Presence): Span | null {
    const obs = presence.obs
    current.obs = obs
    if (!obs) return null
    const span = this.store.getSpan(current.id)
    if (!span) return null
    if (span.label === obs.label && sameContext(span.context, obs.context)) return null
    return this.store.updateSpan(current.id, { context: obs.context, label: obs.label })
  }
}

function sameContext(a: Context | null, b: Context | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function labelOf(kind: SpanKind): string {
  if (kind === 'away') return 'Away'
  if (kind === 'paused') return 'Paused'
  return 'Private'
}
