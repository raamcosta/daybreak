import type { Clock } from '../types'

interface Timer {
  at: number
  every?: number
  callback: () => void
}

/**
 * The clock a replay runs the engine on. It only moves when told to, firing
 * each timer that falls due on the way, like time passing for real. A repeating
 * timer fires at most twice over a long quiet stretch (at its first and its last
 * due time), since the night between two events has nothing for it to do.
 */
export class ReplayClock implements Clock {
  private readonly timers = new Map<number, Timer>()
  private nextId = 1

  constructor(public time: number) {}

  now = (): number => this.time

  setTimeout = (callback: () => void, ms: number): unknown => this.add(callback, ms)

  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  setInterval = (callback: () => void, ms: number): unknown => this.add(callback, ms, ms)

  clearInterval = (handle: unknown): void => {
    this.timers.delete(handle as number)
  }

  /** Moves to `time` (never back), firing what falls due in order. */
  advanceTo(time: number): void {
    for (;;) {
      let next: [number, Timer] | undefined
      for (const entry of this.timers) {
        if (entry[1].at <= time && (!next || entry[1].at < next[1].at)) next = entry
      }
      if (!next) break
      const [id, timer] = next
      this.time = Math.max(this.time, timer.at)
      if (timer.every) {
        const every = timer.every
        const missed = Math.floor((time - timer.at) / every)
        timer.at += missed > 2 ? missed * every : every
      } else {
        this.timers.delete(id)
      }
      timer.callback()
    }
    this.time = Math.max(this.time, time)
  }

  private add(callback: () => void, ms: number, every?: number): number {
    const id = this.nextId++
    this.timers.set(id, { at: this.time + Math.max(0, ms), every, callback })
    return id
  }
}
