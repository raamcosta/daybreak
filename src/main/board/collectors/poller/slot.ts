import type { Clock } from '../../types'
import { PollSkipped } from './poller'
import { clockTime } from './time'

/** How long polls wait after a poll hit the usage limit without saying when it resets. */
export const DEFAULT_LIMIT_BACKOFF_MS = 30 * 60 * 1000

export interface PollSlotDeps {
  clock: Clock
  /** The app's own usage-limit pause (the routine queue's), in ms, or null. */
  appLimitUntil(): number | null
}

/**
 * The one place Claude-based polls run: one at a time, apart from the routine
 * queue so they never hold up a routine. None start while the usage limit is
 * hit, whether the routine queue or a poll found it.
 */
export class PollSlot {
  private tail: Promise<unknown> = Promise.resolve()
  private ownLimitUntil: number | null = null
  private busy = 0

  constructor(private readonly deps: PollSlotDeps) {}

  /** Polls running or waiting for the slot. */
  get pending(): number {
    return this.busy
  }

  /** When polls may start again, in ms, while the usage limit is hit; else null. */
  limitedUntil(): number | null {
    const now = this.deps.clock.now()
    const own = this.ownLimitUntil !== null && this.ownLimitUntil > now ? this.ownLimitUntil : null
    const app = this.deps.appLimitUntil()
    const appUntil = app !== null && app > now ? app : null
    if (own === null) return appUntil
    if (appUntil === null) return own
    return Math.max(own, appUntil)
  }

  /** A poll hit the usage limit: no poll starts until it resets. */
  limitHit(resetsAt: number | undefined): void {
    const now = this.deps.clock.now()
    const until = resetsAt && resetsAt > now ? resetsAt : now + DEFAULT_LIMIT_BACKOFF_MS
    this.ownLimitUntil = Math.max(this.ownLimitUntil ?? 0, until)
  }

  /**
   * Runs `task` once the slot is free. Rejects with `PollSkipped` instead,
   * without waiting, when the usage limit is hit (checked again when its turn comes).
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    try {
      this.checkLimit()
    } catch (error) {
      return Promise.reject(error)
    }
    this.busy++
    const result = this.tail.then(() => {
      this.checkLimit()
      return task()
    })
    this.tail = result.then(
      () => undefined,
      () => undefined
    )
    return result.finally(() => {
      this.busy--
    })
  }

  private checkLimit(): void {
    const until = this.limitedUntil()
    if (until !== null) {
      throw new PollSkipped(`Usage limit hit, checks again after ${clockTime(until)}`)
    }
  }
}
