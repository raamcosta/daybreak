import type { BoardEventInput, BoardSettings, CollectorStatus } from '@shared/board'
import type { Clock, Collector, CollectorContext, Logger } from '../../types'

const MINUTE_MS = 60 * 1000

/** What one poll found, for the sidebar. */
export interface PollResult {
  /** Added after "Checked 2 min ago", e.g. "18 s · 12k tokens". */
  detail?: string
}

/** What a poll gets each time it runs. */
export interface PollContext {
  emit(event: BoardEventInput): void
  settings: BoardSettings
  clock: Clock
  log: Logger
  /** Aborted when the input stops: a long run (a Claude poll) should end then. */
  signal: AbortSignal
  /** The link keys on the open cards, read when called. */
  openCardLinks(): string[]
}

/** Thrown by a poll that did not run on purpose (e.g. the usage limit is hit). Not an error. */
export class PollSkipped extends Error {}

export interface PollerSpec {
  id: string
  label: string
  /** Minutes between polls, read before each one. */
  minutes(settings: BoardSettings): number
  /** Asks once and emits what changed. Throw to show the error; it retries next interval. */
  poll(ctx: PollContext): Promise<PollResult>
}

/**
 * A polled input: polls every few minutes only while I'm active, stops while
 * away or paused. When I'm active again it polls at once if the last poll is
 * older than the interval, else when the interval since it is over. A failed
 * poll shows as `error` with its message and runs again at the next interval.
 * Stopping aborts a running poll.
 */
export class Poller implements Collector {
  readonly mode = 'poll' as const
  private ctx: CollectorContext | null = null
  private timer: unknown
  private running: Promise<void> | null = null
  private abort: AbortController | null = null
  /** A poll was asked for while one ran (e.g. a stop and start): run it when that one ends. */
  private again = false
  /** When the last poll started, worked or not. */
  private lastStartAt: number | null = null
  private unsubscribe: (() => void)[] = []
  private lastPollAt: number | null = null
  private lastEventAt: number | null = null
  private detail: string | null = null
  private error: string | null = null
  private skipped: string | null = null

  constructor(private readonly spec: PollerSpec) {}

  get id(): string {
    return this.spec.id
  }

  get label(): string {
    return this.spec.label
  }

  start(ctx: CollectorContext): void {
    this.stop()
    this.ctx = ctx
    this.unsubscribe.push(
      ctx.activity.onChange((change) => {
        if (change.state === 'active') this.catchUp()
        else this.clearTimer()
        ctx.statusChanged()
      }),
      ctx.onSettingsChange(() => {
        // A new interval applies from now on.
        if (this.timer !== undefined) this.schedule(this.intervalMs())
      })
    )
    if (ctx.activity.state === 'active') this.pollNow()
  }

  stop(): void {
    this.clearTimer()
    this.abort?.abort()
    this.abort = null
    this.again = false
    for (const off of this.unsubscribe) off()
    this.unsubscribe = []
    this.ctx = null
  }

  status(): CollectorStatus {
    const base = {
      id: this.id,
      label: this.label,
      mode: this.mode,
      lastEventAt: this.lastEventAt,
      lastPollAt: this.lastPollAt
    }
    const busy = this.running !== null
    if (this.error) return { ...base, busy, state: 'error', message: this.error }
    return { ...base, busy, state: 'polling', message: this.message() }
  }

  /**
   * I asked for fresh data (the Board screen came to the front, or the
   * refresh button): poll now, unless a poll runs or the last one started
   * less than `minAgeMs` ago. This works while away too: asking means I'm here.
   */
  checkNow(minAgeMs: number): boolean {
    const ctx = this.ctx
    if (!ctx || this.running) return false
    if (this.lastStartAt !== null && ctx.clock.now() - this.lastStartAt < minAgeMs) return false
    this.pollNow()
    return true
  }

  /** Runs a poll now (after the running one, if any). Then waits the interval for the next. */
  pollNow(): void {
    const ctx = this.ctx
    if (!ctx) return
    if (this.running) {
      this.again = true
      return
    }
    this.clearTimer()
    this.lastStartAt = ctx.clock.now()
    const abort = new AbortController()
    this.abort = abort
    let emitted = false
    const emit = (event: BoardEventInput): void => {
      if (abort.signal.aborted) return
      emitted = true
      ctx.emit(event)
    }
    this.running = this.spec
      .poll({
        emit,
        settings: ctx.settings(),
        clock: ctx.clock,
        log: ctx.log,
        signal: abort.signal,
        openCardLinks: () => ctx.openCardLinks()
      })
      .then(
        (result) => {
          if (abort.signal.aborted) return
          this.lastPollAt = ctx.clock.now()
          this.detail = result.detail ?? null
          this.error = null
          this.skipped = null
        },
        (error: unknown) => {
          if (abort.signal.aborted) return
          if (error instanceof PollSkipped) {
            this.skipped = error.message
            return
          }
          this.error = errorText(error)
          ctx.log.warn(`The poll failed: ${this.error}`)
        }
      )
      .finally(() => {
        this.running = null
        if (this.abort === abort) this.abort = null
        if (emitted) this.lastEventAt = ctx.clock.now()
        // Read again: a stop and start while this ran gives a new context.
        const current = this.ctx
        if (!current) return
        if (current.activity.state === 'active') {
          if (this.again) {
            this.again = false
            this.pollNow()
          } else this.schedule(this.intervalMs())
        }
        current.statusChanged()
      })
    // So the sidebar can show that it is checking.
    ctx.statusChanged()
  }

  /** I'm active again: poll now if the last one is older than the interval, else wait the rest. */
  private catchUp(): void {
    const ctx = this.ctx
    if (!ctx || this.running) return
    const sinceLast = this.lastStartAt === null ? null : ctx.clock.now() - this.lastStartAt
    const interval = this.intervalMs()
    if (sinceLast === null || sinceLast >= interval) this.pollNow()
    else this.schedule(interval - sinceLast)
  }

  /** Resolves when no poll is running, for tests. */
  async idle(): Promise<void> {
    while (this.running) await this.running
  }

  private intervalMs(): number {
    return this.ctx ? this.spec.minutes(this.ctx.settings()) * MINUTE_MS : 0
  }

  private schedule(waitMs: number): void {
    const ctx = this.ctx
    if (!ctx) return
    this.clearTimer()
    this.timer = ctx.clock.setTimeout(() => {
      this.timer = undefined
      if (ctx.activity.state === 'active') this.pollNow()
    }, waitMs)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.ctx?.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  private message(): string | null {
    const ctx = this.ctx
    const parts: string[] = []
    if (ctx && ctx.activity.state !== 'active') parts.push('Waits until you are back')
    if (this.skipped) parts.push(this.skipped)
    if (this.lastPollAt !== null && ctx) {
      parts.push(`Checked ${ago(ctx.clock.now() - this.lastPollAt)}`)
      if (this.detail) parts.push(this.detail)
    }
    return parts.length > 0 ? parts.join(' · ') : null
  }
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.floor(minutes / 60)} h ago`
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
