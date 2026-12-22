import { describe, expect, it } from 'vitest'
import { clockJumpWake } from './wake'

function fakeClock(): {
  now: number
  tick: () => void
  timers: { setInterval(cb: () => void): unknown; clearInterval(): void }
  stopped: boolean
} {
  const clock = {
    now: 0,
    stopped: false,
    callback: undefined as (() => void) | undefined,
    tick: () => clock.callback?.(),
    timers: {
      setInterval: (cb: () => void) => {
        clock.callback = cb
        return 1
      },
      clearInterval: () => {
        clock.stopped = true
      }
    }
  }
  return clock
}

describe('clock jump wake', () => {
  it('says "resume" when a tick comes much later than planned', () => {
    const clock = fakeClock()
    const wake = clockJumpWake({
      intervalMs: 30_000,
      thresholdMs: 120_000,
      now: () => clock.now,
      timers: clock.timers
    })
    let resumes = 0
    wake.on('resume', () => resumes++)
    wake.on('unlock-screen', () => (resumes += 100))

    clock.now = 31_000
    clock.tick()
    clock.now = 61_000 + 60_000
    clock.tick()
    expect(resumes).toBe(0)

    clock.now += 30_000 + 10 * 60_000
    clock.tick()
    expect(resumes).toBe(1)

    wake.stop()
    expect(clock.stopped).toBe(true)
  })
})
