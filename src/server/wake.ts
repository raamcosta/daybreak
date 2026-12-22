import type { PowerEvents } from '../main/power'

export interface ClockJumpOptions {
  intervalMs: number
  /** A tick this much later than planned counts as a wake. */
  thresholdMs: number
  now: () => number
  timers: {
    setInterval(callback: () => void, ms: number): unknown
    clearInterval(handle: unknown): void
  }
}

export interface ClockJumpWake extends PowerEvents {
  stop(): void
}

/**
 * Without Electron's powerMonitor, a sleep shows up as a timer that fires
 * much later than it should: timers don't run while the Mac sleeps.
 */
export function clockJumpWake(options: ClockJumpOptions): ClockJumpWake {
  const listeners: (() => void)[] = []
  let last = options.now()
  const handle = options.timers.setInterval(() => {
    const now = options.now()
    const late = now - last - options.intervalMs
    last = now
    if (late > options.thresholdMs) for (const listener of listeners) listener()
  }, options.intervalMs)

  return {
    on(event, listener) {
      if (event === 'resume') listeners.push(listener)
    },
    stop() {
      options.timers.clearInterval(handle)
    }
  }
}
