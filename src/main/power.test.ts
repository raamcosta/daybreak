import { describe, expect, it } from 'vitest'
import { Power, type PowerEvents } from './power'

const MINUTE = 60_000

class FakeMac implements PowerEvents {
  now = 0
  private listeners: Record<string, (() => void)[]> = {}
  private timers = new Map<number, { at: number; callback: () => void }>()
  private nextId = 1

  on(event: string, listener: () => void): void {
    ;(this.listeners[event] ??= []).push(listener)
  }

  emit(event: 'suspend' | 'resume' | 'unlock-screen'): void {
    for (const listener of this.listeners[event] ?? []) listener()
  }

  readonly timerApi = {
    setTimeout: (callback: () => void, ms: number): unknown => {
      const id = this.nextId++
      this.timers.set(id, { at: this.now + ms, callback })
      return id
    },
    clearTimeout: (handle: unknown): void => {
      this.timers.delete(handle as number)
    }
  }

  /** Moves the clock and fires the timers that are due, as a wake from sleep does. */
  advance(ms: number): void {
    this.now += ms
    for (;;) {
      const due = [...this.timers].find(([, timer]) => timer.at <= this.now)
      if (!due) return
      this.timers.delete(due[0])
      due[1].callback()
    }
  }
}

function power(mac: FakeMac): Power {
  return new Power(mac, () => mac.now, mac.timerApi)
}

describe('power', () => {
  it('counts as asleep from suspend until the Mac wakes or unlocks', () => {
    const mac = new FakeMac()
    const p = power(mac)
    let awakeCalls = 0
    p.onAwake(() => awakeCalls++)

    expect(p.asleep).toBe(false)
    mac.emit('suspend')
    expect(p.asleep).toBe(true)
    mac.emit('resume')
    expect(p.asleep).toBe(false)
    mac.emit('suspend')
    mac.emit('unlock-screen')
    expect(p.asleep).toBe(false)
    expect(awakeCalls).toBe(2)
  })

  it('does not count the time the Mac sleeps as awake time', () => {
    const mac = new FakeMac()
    const p = power(mac)
    mac.advance(5 * MINUTE)
    mac.emit('suspend')
    mac.advance(120 * MINUTE)
    expect(p.awakeMs()).toBe(5 * MINUTE)
    mac.emit('resume')
    mac.advance(MINUTE)
    expect(p.awakeMs()).toBe(6 * MINUTE)
  })

  it('does not fire a time limit in a short wake while the lid is closed', () => {
    const mac = new FakeMac()
    const p = power(mac)
    let fired = false
    p.after(10 * MINUTE, () => (fired = true))

    mac.advance(4 * MINUTE)
    mac.emit('suspend')
    // A dark wake 17 minutes later runs the timer, but sends no 'resume'.
    mac.advance(17 * MINUTE)
    expect(fired).toBe(false)

    mac.emit('resume')
    mac.advance(5 * MINUTE)
    expect(fired).toBe(false)
    mac.advance(MINUTE)
    expect(fired).toBe(true)
  })

  it('fires a time limit on time when the Mac stays awake, and not after it is cancelled', () => {
    const mac = new FakeMac()
    const p = power(mac)
    let fired = 0
    p.after(10 * MINUTE, () => fired++)
    const cancel = p.after(10 * MINUTE, () => fired++)
    cancel()
    mac.advance(10 * MINUTE)
    expect(fired).toBe(1)
  })
})
