import type { IpcMainInvokeEvent } from 'electron'
import type { PowerEventName, PowerSource } from './activity'
import type { Clock } from './types'

/** A clock that only moves when a test calls `advance`, firing the timers that are due. */
export class FakeClock implements Clock {
  private timers = new Map<number, { at: number; every?: number; callback: () => void }>()
  private nextId = 1
  /** How many timer callbacks have run. */
  fired = 0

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

  /** Timers still waiting. */
  get pending(): number {
    return this.timers.size
  }

  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      const due = [...this.timers]
        .filter(([, timer]) => timer.at <= end)
        .sort(([, a], [, b]) => a.at - b.at)[0]
      if (!due) break
      const [id, timer] = due
      this.time = Math.max(this.time, timer.at)
      if (timer.every) timer.at += timer.every
      else this.timers.delete(id)
      this.fired++
      timer.callback()
    }
    this.time = end
  }

  private add(callback: () => void, ms: number, every?: number): number {
    const id = this.nextId++
    this.timers.set(id, { at: this.time + ms, every, callback })
    return id
  }
}

/** Electron's powerMonitor, driven by the test. */
export class FakePower implements PowerSource {
  idleSeconds = 0
  private listeners = new Map<PowerEventName, Set<() => void>>()

  on(event: PowerEventName, listener: () => void): void {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
  }

  removeListener(event: PowerEventName, listener: () => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  getSystemIdleTime(): number {
    return this.idleSeconds
  }

  emit(event: PowerEventName): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener()
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0)
  }
}

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

/** Stands in for ipcMain: `invoke` calls a handler like the page would. */
export class FakeIpc {
  private readonly listeners = new Map<string, Listener>()

  handle(channel: string, listener: Listener): void {
    this.listeners.set(channel, listener)
  }

  channels(): string[] {
    return [...this.listeners.keys()]
  }

  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const listener = this.listeners.get(channel)
    if (!listener) throw new Error(`No handler for ${channel}`)
    return listener({} as IpcMainInvokeEvent, ...args)
  }
}
