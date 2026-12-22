import { describe, expect, it } from 'vitest'
import { ReplayClock } from './replayClock'

describe('the replay clock', () => {
  it('fires timeouts in order at their own times, and never goes back', () => {
    const clock = new ReplayClock(1000)
    const fired: [string, number][] = []
    clock.setTimeout(() => fired.push(['late', clock.now()]), 500)
    clock.setTimeout(() => {
      fired.push(['early', clock.now()])
      clock.setTimeout(() => fired.push(['chained', clock.now()]), 100)
    }, 200)
    const cancelled = clock.setTimeout(() => fired.push(['cancelled', clock.now()]), 300)
    clock.clearTimeout(cancelled)

    clock.advanceTo(2000)
    clock.advanceTo(1500)

    expect(fired).toEqual([
      ['early', 1200],
      ['chained', 1300],
      ['late', 1500]
    ])
    expect(clock.now()).toBe(2000)
  })

  it('fires a repeating timer at its first and last due time over a long gap', () => {
    const clock = new ReplayClock(0)
    const fired: number[] = []
    clock.setInterval(() => fired.push(clock.now()), 30)

    clock.advanceTo(100)
    clock.advanceTo(10_000)

    expect(fired).toEqual([30, 60, 90, 120, 9990])
  })
})
