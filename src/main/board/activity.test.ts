import { describe, expect, it } from 'vitest'
import { ActivityState, IDLE_CHECK_MS } from './activity'
import { FakeClock, FakePower } from './testSupport'
import type { ActivityChange, InputChange } from './types'

const MINUTE = 60_000
const START = 1_000_000_000_000

function setup(paused = false): {
  power: FakePower
  clock: FakeClock
  activity: ActivityState
  changes: ActivityChange[]
} {
  const power = new FakePower()
  const clock = new FakeClock(START)
  const activity = new ActivityState({
    power,
    clock,
    awayMinutes: () => 5,
    paused,
    meetingAt: () => null
  })
  const changes: ActivityChange[] = []
  activity.onChange((change) => changes.push(change))
  activity.start()
  return { power, clock, activity, changes }
}

describe('activity state', () => {
  it('goes away at once on lock or sleep, and comes back on unlock or wake', () => {
    const { power, clock, activity, changes } = setup()
    expect(activity.state).toBe('active')

    clock.advance(MINUTE)
    power.emit('suspend')
    clock.advance(30 * MINUTE)
    power.emit('resume')

    expect(activity.state).toBe('active')
    expect(changes).toEqual([
      { state: 'away', since: START + MINUTE, reason: 'sleep' },
      { state: 'active', since: START + 31 * MINUTE, reason: 'wake' }
    ])

    power.emit('lock-screen')
    power.emit('unlock-screen')
    expect(changes.at(-1)).toMatchObject({ state: 'active', reason: 'unlock' })
  })

  it('stays away after waking while the screen is still locked', () => {
    const { power, clock, activity, changes } = setup()

    clock.advance(MINUTE)
    power.emit('lock-screen')
    power.emit('suspend')
    clock.advance(30 * MINUTE)
    power.emit('resume')
    expect(activity.state).toBe('away')

    clock.advance(MINUTE)
    power.emit('unlock-screen')
    expect(activity.state).toBe('active')
    expect(changes).toEqual([
      { state: 'away', since: START + MINUTE, reason: 'lock' },
      { state: 'active', since: START + 32 * MINUTE, reason: 'unlock' }
    ])
  })

  it('a wake does not end a lock that idle time started', () => {
    const { power, clock, activity } = setup()

    power.idleSeconds = 5 * 60
    clock.advance(IDLE_CHECK_MS)
    power.emit('lock-screen')
    power.emit('suspend')
    power.emit('resume')
    power.idleSeconds = 0
    clock.advance(IDLE_CHECK_MS)

    expect(activity.state).toBe('away')
    power.emit('unlock-screen')
    expect(activity.state).toBe('active')
  })

  it('notes a minute without input, and the input that ends it', () => {
    const { power, clock, activity } = setup()
    const breaks: InputChange[] = []
    activity.onInputChange((change) => breaks.push(change))

    power.idleSeconds = 50
    clock.advance(IDLE_CHECK_MS)
    power.idleSeconds = 65
    clock.advance(IDLE_CHECK_MS)
    const lastInput = clock.now() - 65_000
    power.idleSeconds = 80
    clock.advance(IDLE_CHECK_MS)
    power.idleSeconds = 3
    clock.advance(IDLE_CHECK_MS)

    expect(breaks).toEqual([
      { idle: true, since: lastInput },
      { idle: false, since: clock.now() - 3000 }
    ])
    expect(activity.state).toBe('active')
  })

  it('goes away after 5 minutes without input, counted from the last input', () => {
    const { power, clock, activity, changes } = setup()

    power.idleSeconds = 4 * 60
    clock.advance(IDLE_CHECK_MS)
    expect(activity.state).toBe('active')

    power.idleSeconds = 5 * 60
    clock.advance(IDLE_CHECK_MS)
    expect(activity.state).toBe('away')
    expect(activity.since).toBe(clock.now() - 5 * MINUTE)

    power.idleSeconds = 2
    clock.advance(IDLE_CHECK_MS)
    expect(changes.map((c) => [c.state, c.reason])).toEqual([
      ['away', 'idle'],
      ['active', 'input']
    ])
    expect(changes[1].since).toBe(clock.now() - 2000)
  })

  it('stays away while locked, even when the idle time is short', () => {
    const { power, clock, activity } = setup()

    power.emit('lock-screen')
    power.idleSeconds = 0
    clock.advance(IDLE_CHECK_MS)

    expect(activity.state).toBe('away')
  })

  it('reads the away minutes from the settings on each check', () => {
    const power = new FakePower()
    const clock = new FakeClock(START)
    let minutes = 10
    const activity = new ActivityState({
      power,
      clock,
      awayMinutes: () => minutes,
      paused: false,
      meetingAt: () => null
    })
    activity.start()

    power.idleSeconds = 6 * 60
    clock.advance(IDLE_CHECK_MS)
    expect(activity.state).toBe('active')
    minutes = 5
    clock.advance(IDLE_CHECK_MS)
    expect(activity.state).toBe('away')
  })

  it('pause wins over everything until resume', () => {
    const { power, activity, changes } = setup()

    activity.setPaused(true)
    power.emit('lock-screen')
    power.emit('unlock-screen')
    expect(activity.state).toBe('paused')

    power.emit('lock-screen')
    activity.setPaused(false)
    expect(activity.state).toBe('away')
    expect(changes.map((c) => c.reason)).toEqual(['pause', 'resume'])
  })

  it('starts paused when the settings say so, and without power only pause changes it', () => {
    const clock = new FakeClock(START)
    const activity = new ActivityState({
      power: null,
      clock,
      awayMinutes: () => 5,
      paused: true,
      meetingAt: () => null
    })
    activity.start()
    expect(activity.state).toBe('paused')
    activity.setPaused(false)
    expect(activity.state).toBe('active')
    expect(clock.pending).toBe(0)
  })

  it('stop removes its listeners and its timer', () => {
    const { power, clock, activity } = setup()

    activity.stop()

    expect(power.listenerCount()).toBe(0)
    expect(clock.pending).toBe(0)
    power.emit('lock-screen')
    expect(activity.state).toBe('active')
  })
})
