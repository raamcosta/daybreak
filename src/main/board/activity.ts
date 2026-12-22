import type { ActivityKind, ActivityReason } from '@shared/board'
import type { AgendaMeeting } from './agenda'
import type { Activity, ActivityChange, Clock, InputChange } from './types'

export type PowerEventName = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume'

/** The part of Electron's `powerMonitor` the Board uses, so tests and browser mode can fake it. */
export interface PowerSource {
  on(event: PowerEventName, listener: () => void): unknown
  removeListener(event: PowerEventName, listener: () => void): unknown
  /** Seconds since the last keyboard or mouse input. */
  getSystemIdleTime(): number
}

export const IDLE_CHECK_MS = 15_000

/** No input for this long is a break worth noting, though not away. */
export const NO_INPUT_MS = 60_000

export interface ActivityStateDeps {
  /** null: no power events and no idle time (browser mode), so only pause changes the state. */
  power: PowerSource | null
  clock: Clock
  /** Read on each check, so a settings change applies at once. */
  awayMinutes(): number
  paused: boolean
  /** The calendar meeting going on at a time, if any. */
  meetingAt(at: number): AgendaMeeting | null
  checkMs?: number
}

type AwayReason = 'lock' | 'sleep' | 'idle'

/**
 * Am I at the Mac? Away starts at once on lock or sleep, or after
 * `awayMinutes` with no input. Each reason ends on its own: unlock ends a lock
 * (and the rest), wake ends sleep and idle, input ends idle. I'm back once no
 * reason is left, so waking the Mac on the lock screen keeps me away. Pause
 * wins over all until resume.
 *
 * No input during a calendar meeting is not away: I'm sitting in the meeting
 * (listening, watching a screen share). The state stays `active` and says
 * which meeting, from the meeting's start or my last input, whichever is
 * later. Lock and sleep are still away.
 */
export class ActivityState implements Activity {
  private readonly awayFor = new Set<AwayReason>()
  private paused: boolean
  /** The meeting I'm in with no input; only counts while nothing else makes me away. */
  private held: AgendaMeeting | null = null
  private current: { state: ActivityKind; since: number; meeting: AgendaMeeting | null }
  private readonly listeners = new Set<(change: ActivityChange) => void>()
  private readonly inputListeners = new Set<(change: InputChange) => void>()
  private idleSince: number | null = null
  private readonly unsubscribe: (() => void)[] = []
  private timer: unknown

  constructor(private readonly deps: ActivityStateDeps) {
    this.paused = deps.paused
    this.current = { state: this.computed(), since: deps.clock.now(), meeting: null }
  }

  get state(): ActivityKind {
    return this.current.state
  }

  get since(): number {
    return this.current.since
  }

  get meeting(): AgendaMeeting | null {
    return this.current.meeting
  }

  idleMs(): number {
    try {
      return (this.deps.power?.getSystemIdleTime() ?? 0) * 1000
    } catch {
      return 0
    }
  }

  onChange(listener: (change: ActivityChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onInputChange(listener: (change: InputChange) => void): () => void {
    this.inputListeners.add(listener)
    return () => this.inputListeners.delete(listener)
  }

  start(): void {
    const { power, clock } = this.deps
    if (!power || this.timer !== undefined) return
    const on = (event: PowerEventName, listener: () => void): void => {
      power.on(event, listener)
      this.unsubscribe.push(() => power.removeListener(event, listener))
    }
    on('lock-screen', () => this.goAway('lock', clock.now()))
    on('suspend', () => this.goAway('sleep', clock.now()))
    on('unlock-screen', () => this.comeBack(['lock', 'sleep', 'idle'], 'unlock', clock.now()))
    on('resume', () => this.comeBack(['sleep', 'idle'], 'wake', clock.now()))
    this.timer = clock.setInterval(() => this.checkIdle(), this.deps.checkMs ?? IDLE_CHECK_MS)
    this.checkIdle()
  }

  stop(): void {
    if (this.timer !== undefined) this.deps.clock.clearInterval(this.timer)
    this.timer = undefined
    for (const off of this.unsubscribe.splice(0)) off()
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.update(paused ? 'pause' : 'resume', this.deps.clock.now())
  }

  /** Reads the idle time now. Runs every 15 s while started. */
  checkIdle(): void {
    const { power, clock } = this.deps
    if (!power) return
    let idleMs: number
    try {
      idleMs = power.getSystemIdleTime() * 1000
    } catch {
      return
    }
    const now = clock.now()
    const lastInput = now - idleMs
    this.noteInput(idleMs, lastInput)
    const limitMs = this.deps.awayMinutes() * 60_000
    if (idleMs < limitMs) {
      if (this.held) {
        this.held = null
        this.update('input', lastInput)
      }
      this.comeBack(['idle'], 'input', lastInput)
      return
    }
    const meeting = this.deps.meetingAt(now)
    if (meeting) {
      this.holdMeeting(meeting, Math.max(lastInput, meeting.start))
      return
    }
    const ended = this.held
    this.held = null
    if (this.awayFor.size === 0) this.goAway('idle', Math.max(lastInput, ended?.end ?? lastInput))
  }

  // The live board reads the idle time when it needs it; saving the breaks lets a replay read it too.
  private noteInput(idleMs: number, lastInput: number): void {
    const idle = idleMs >= NO_INPUT_MS
    if (idle === (this.idleSince !== null)) return
    this.idleSince = idle ? lastInput : null
    for (const listener of [...this.inputListeners]) listener({ idle, since: lastInput })
  }

  private holdMeeting(meeting: AgendaMeeting, since: number): void {
    if ([...this.awayFor].some((reason) => reason !== 'idle')) return
    this.awayFor.delete('idle')
    if (this.held && sameMeeting(this.held, meeting)) return
    this.held = meeting
    this.update('meeting', since)
  }

  private goAway(reason: AwayReason, since: number): void {
    const wasAway = this.awayFor.size > 0
    this.awayFor.add(reason)
    this.held = null
    if (!wasAway) this.update(reason, since)
  }

  private comeBack(ends: AwayReason[], reason: ActivityReason, since: number): void {
    if (this.awayFor.size === 0) return
    for (const end of ends) this.awayFor.delete(end)
    if (this.awayFor.size === 0) this.update(reason, since)
  }

  private computed(): ActivityKind {
    if (this.paused) return 'paused'
    return this.awayFor.size === 0 ? 'active' : 'away'
  }

  private update(reason: ActivityReason, since: number): void {
    const state = this.computed()
    const meeting = state === 'active' ? this.held : null
    const same =
      state === this.current.state &&
      (meeting === null
        ? this.current.meeting === null
        : !!this.current.meeting && sameMeeting(meeting, this.current.meeting))
    if (same) return
    this.current = { state, since, meeting }
    const change: ActivityChange = { state, since, reason, ...(meeting ? { meeting } : {}) }
    for (const listener of [...this.listeners]) listener(change)
  }
}

function sameMeeting(a: AgendaMeeting, b: AgendaMeeting): boolean {
  return a.key === b.key && a.start === b.start && a.end === b.end
}
