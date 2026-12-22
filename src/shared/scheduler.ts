/** What the scheduler knows about one routine. */
export interface RoutineSchedule {
  /** Newest period the scheduler finished for it. "Run now" runs don't count. */
  lastPeriod?: string
  /** Next scheduled run (ISO time). Unset when the routine is paused. */
  nextRunAt?: string
  /** Not saved by the builder yet, so it doesn't run on its schedule. */
  draft?: boolean
  /**
   * Saved, but its files (or a source it uses) have changes that are not
   * saved yet. Its scheduled runs wait until I save or discard them.
   */
  editing?: boolean
  /** Editing, and a scheduled run is due now and waits. */
  held?: boolean
}

export interface SchedulerStatus {
  routines: Record<string, RoutineSchedule>
}
