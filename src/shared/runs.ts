import type { ItemRef, RunKind, RunRecord } from './model'

/** One Claude run waiting in the queue or running now. */
export interface QueuedRun {
  id: string
  kind: RunKind
  /** Short human line, e.g. "Plan: Journal". */
  label: string
  routineId?: string
  sourceId?: string
  period: string
  item?: ItemRef
  queuedAt: string
  startedAt?: string
}

export interface RunsStatus {
  running: QueuedRun[]
  queued: QueuedRun[]
  maxConcurrent: number
  /** Set while the queue waits for the usage limit to reset. */
  pausedUntil?: string
  pauseReason?: string
  /** The latest finished runs, newest first. Failed ones are also kept on disk. */
  recent: RunRecord[]
}

/** What one routine run produced. */
export interface RunSummary {
  routineId: string
  period: string
  status: 'success' | 'failed'
  items: ItemRef[]
  counts: { proposals: number; reports: number; reminders: number }
  error?: string
  /** The failed run, so the UI can open its session. */
  failedRun?: RunRecord
}
