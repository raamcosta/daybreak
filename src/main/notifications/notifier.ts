import type { IpcEvent, IpcEventPayload, RunToOpen, ToastTone } from '@shared/ipc'
import type { RunRef } from '@shared/pipeline'

export interface NotificationLike {
  on(event: 'click', listener: () => void): void
  show(): void
}

export interface NotifierWindow {
  isFocused(): boolean
  /** Shows and focuses the window. */
  reveal(): void
  send<E extends IpcEvent>(event: E, payload: IpcEventPayload<E>): void
}

export interface NotifierDeps {
  createNotification(options: { title: string; body: string }): NotificationLike
  window(): NotifierWindow
}

/** A run that now waits for me. */
export interface WaitingRun {
  ref: RunRef
  routineTitle: string
  stepId: string
  kind: 'approve' | 'report'
}

/** A step that just failed. */
export interface FailedRun {
  ref: RunRef
  routineTitle: string
  stepId: string
  error: string
}

/** Long enough for a useful hint, short enough for a macOS banner. */
const MAX_ERROR_LENGTH = 120

export function failedText(run: FailedRun): { title: string; body: string } {
  const firstLine =
    run.error
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  const error =
    firstLine.length > MAX_ERROR_LENGTH
      ? `${firstLine.slice(0, MAX_ERROR_LENGTH - 1).trimEnd()}…`
      : firstLine
  const at = `At "${run.stepId}"`
  return { title: `${run.routineTitle} failed`, body: error ? `${at}: ${error}` : at }
}

export function waitingText(run: WaitingRun): string {
  if (run.kind === 'report') return 'The report is ready'
  if (run.stepId === 'retro-approve') return 'The retro has ideas to approve'
  return `Waiting for your approval at "${run.stepId}"`
}

export class Notifier {
  constructor(private readonly deps: NotifierDeps) {}

  /** A gate or a report waits for me: an OS notification, or a toast while the window is focused. */
  runWaiting(run: WaitingRun): void {
    this.notify(
      { title: run.routineTitle, body: waitingText(run) },
      { ref: run.ref, stepId: run.stepId }
    )
  }

  /** A step failed: same as runWaiting, with an error toast. */
  runFailed(run: FailedRun): void {
    this.notify(failedText(run), { ref: run.ref, stepId: run.stepId }, 'error')
  }

  private notify(
    message: { title: string; body: string },
    open: RunToOpen,
    tone?: ToastTone
  ): void {
    const window = this.deps.window()
    if (window.isFocused()) {
      window.send('notifications:toast', { ...message, open, ...(tone && { tone }) })
      return
    }
    const notification = this.deps.createNotification(message)
    notification.on('click', () => {
      const target = this.deps.window()
      target.reveal()
      target.send('pipeline:open', open)
    })
    notification.show()
  }
}
