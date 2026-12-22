/** Electron's `powerMonitor`, narrowed to the events that say when the Mac sleeps and wakes. */
export interface PowerEvents {
  on(event: 'suspend' | 'resume' | 'unlock-screen', listener: () => void): void
}

/** Runs a callback after some time that the Mac was awake. Returns a function that cancels it. */
export interface AwakeTimer {
  after(ms: number, callback: () => void): () => void
}

export interface PowerTimers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** Shortest wait before checking again, so a timer that fires early never spins. */
const MIN_RECHECK_MS = 1000

/**
 * Knows if the Mac sleeps, and how long it was awake.
 *
 * With the lid closed, macOS wakes for a few seconds now and then ("dark wakes").
 * Timers fire then, and they count the hours of sleep as time that passed. Dark
 * wakes send no 'resume', so the Mac counts as asleep from 'suspend' until I
 * really wake it or unlock it.
 */
export class Power implements AwakeTimer {
  private sleptMs = 0
  private sleepStart: number | undefined
  private readonly startedAt: number
  private readonly awakeListeners: (() => void)[] = []

  constructor(
    events: PowerEvents,
    private readonly now: () => number,
    private readonly timers: PowerTimers,
    private readonly log: (message: string) => void = () => {}
  ) {
    this.startedAt = now()
    events.on('suspend', () => this.sleep())
    events.on('resume', () => this.wake('resume'))
    events.on('unlock-screen', () => this.wake('unlock'))
  }

  get asleep(): boolean {
    return this.sleepStart !== undefined
  }

  /** Called when the Mac wakes for real or is unlocked, after `asleep` turns false. */
  onAwake(listener: () => void): void {
    this.awakeListeners.push(listener)
  }

  /** Time the Mac was awake since this object was made. It stands still while the Mac sleeps. */
  awakeMs(): number {
    const now = this.now()
    const sleeping = this.sleepStart === undefined ? 0 : now - this.sleepStart
    return now - this.startedAt - this.sleptMs - sleeping
  }

  after(ms: number, callback: () => void): () => void {
    const due = this.awakeMs() + ms
    let handle: unknown
    let cancelled = false
    const arm = (wait: number): void => {
      handle = this.timers.setTimeout(check, wait)
    }
    const check = (): void => {
      if (cancelled) return
      const left = due - this.awakeMs()
      if (left <= 0) callback()
      else arm(Math.max(left, MIN_RECHECK_MS))
    }
    arm(ms)
    return () => {
      cancelled = true
      this.timers.clearTimeout(handle)
    }
  }

  private sleep(): void {
    if (this.sleepStart !== undefined) return
    this.sleepStart = this.now()
    this.log('The Mac sleeps: scheduled runs wait, and time limits stop')
  }

  private wake(reason: string): void {
    if (this.sleepStart !== undefined) {
      this.sleptMs += this.now() - this.sleepStart
      this.sleepStart = undefined
      this.log(`The Mac is awake (${reason})`)
    }
    for (const listener of this.awakeListeners) listener()
  }
}
