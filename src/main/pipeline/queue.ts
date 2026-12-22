import { randomUUID } from 'node:crypto'
import type { QueuedRun, RunsStatus } from '@shared/runs'
import type { ClaudeRunOutcome } from '../claude'

export type RunInfo = Omit<QueuedRun, 'id' | 'queuedAt' | 'startedAt'>

/** Starts one Claude run. Called again, for a fresh run, after a usage-limit pause. */
export type RunTask = () => Promise<ClaudeRunOutcome>

export interface RunQueueOptions {
  maxConcurrent: number
  /** How long to pause when the usage limit gives no reset time, or one in the past. */
  defaultBackoffMs: number
  now: () => Date
}

interface Entry {
  run: QueuedRun
  task: RunTask
  resolve: (outcome: ClaudeRunOutcome) => void
  reject: (error: unknown) => void
}

/**
 * Runs Claude tasks first in, first out, at most `maxConcurrent` at a time.
 * A run that hits the usage limit pauses the queue until the limit resets and
 * goes back to the front, so its caller just waits longer.
 */
export class RunQueue {
  private readonly queued: Entry[] = []
  private readonly running = new Set<Entry>()
  private readonly listeners = new Set<() => void>()
  private maxConcurrent: number
  private pausedUntil?: Date
  private pauseReason?: string
  private resumeTimer?: NodeJS.Timeout

  constructor(private readonly options: RunQueueOptions) {
    this.maxConcurrent = checkConcurrency(options.maxConcurrent)
  }

  run(info: RunInfo, task: RunTask): Promise<ClaudeRunOutcome> {
    return new Promise((resolve, reject) => {
      const run: QueuedRun = { ...info, id: randomUUID(), queuedAt: this.nowIso() }
      this.queued.push({ run, task, resolve, reject })
      this.changed()
      this.pump()
    })
  }

  status(): Omit<RunsStatus, 'recent'> {
    return {
      running: [...this.running].map((entry) => entry.run),
      queued: this.queued.map((entry) => entry.run),
      maxConcurrent: this.maxConcurrent,
      pausedUntil: this.pausedUntil?.toISOString(),
      pauseReason: this.pauseReason
    }
  }

  setMaxConcurrent(value: number): void {
    this.maxConcurrent = checkConcurrency(value)
    this.changed()
    this.pump()
  }

  /** Ends a usage-limit pause early, e.g. when I know the limit has reset. */
  resume(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.resumeTimer = undefined
    this.pausedUntil = undefined
    this.pauseReason = undefined
    this.changed()
    this.pump()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
  }

  private pump(): void {
    while (!this.pausedUntil && this.running.size < this.maxConcurrent && this.queued.length > 0) {
      const entry = this.queued.shift() as Entry
      this.start(entry)
    }
  }

  private start(entry: Entry): void {
    entry.run = { ...entry.run, startedAt: this.nowIso() }
    this.running.add(entry)
    this.changed()
    entry
      .task()
      .then((outcome) => {
        this.running.delete(entry)
        if (outcome.status === 'usage-limit') {
          this.pause(outcome.usageLimit?.resetsAt, outcome.error ?? 'Usage limit reached')
          entry.run = { ...entry.run, startedAt: undefined }
          this.queued.unshift(entry)
        } else {
          entry.resolve(outcome)
        }
      })
      .catch((error: unknown) => {
        this.running.delete(entry)
        entry.reject(error)
      })
      .finally(() => {
        this.changed()
        this.pump()
      })
  }

  private pause(resetsAt: Date | undefined, reason: string): void {
    const now = this.options.now().getTime()
    const until =
      resetsAt && resetsAt.getTime() > now
        ? resetsAt
        : new Date(now + this.options.defaultBackoffMs)
    if (this.pausedUntil && this.pausedUntil >= until) return
    this.pausedUntil = until
    this.pauseReason = reason
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.resumeTimer = setTimeout(() => this.resume(), until.getTime() - now)
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  private nowIso(): string {
    return this.options.now().toISOString()
  }
}

function checkConcurrency(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Runs at a time must be a whole number of at least 1, got ${value}`)
  }
  return value
}
