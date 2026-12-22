import type { CollectorStatus } from '@shared/board'
import type { HerdrBackend } from '@shared/settings'
import type { Collector, CollectorContext } from '../../types'

/** Which herdr the Board listens to. */
export interface HerdrBackendSource {
  /** Until it is known, this is the default, so commands still have one to use. */
  current(): HerdrBackend
  /** False until the app has said which herdr to use. */
  known(): boolean
  /**
   * Also called the first time it becomes known, even if it stays the default.
   * Returns a function that removes the listener.
   */
  onChange(listener: (backend: HerdrBackend) => void): () => void
}

/** The app sets it from Settings once they load, and again on each change. */
export interface HerdrBackendLink extends HerdrBackendSource {
  use(backend: HerdrBackend): void
}

/**
 * With no `initial`, the pick is unknown until the first `use()`, so the
 * herdr input waits for Settings instead of starting the wrong herdr first.
 */
export function herdrBackendLink(initial?: HerdrBackend): HerdrBackendLink {
  let current: HerdrBackend = initial ?? 'tui'
  let known = initial !== undefined
  const listeners = new Set<(backend: HerdrBackend) => void>()
  return {
    current: () => current,
    known: () => known,
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    use(backend) {
      if (known && backend === current) return
      known = true
      current = backend
      for (const listener of [...listeners]) listener(backend)
    }
  }
}

export const HERDR_WAITING_FOR_SETTINGS = 'Waiting for settings'

/**
 * The `herdr` input for whichever backend is picked. Each backend's input is
 * made once and kept, so stopping and starting the inputs keeps what it knows.
 * When the pick changes while running, it stops one and starts the other.
 * Until the pick is known it starts none, so the wrong herdr never starts.
 */
export class HerdrBackendCollector implements Collector {
  readonly id = 'herdr'
  readonly label = 'herdr'
  readonly mode = 'push' as const

  private readonly made = new Map<HerdrBackend, Collector>()
  private ctx: CollectorContext | null = null
  private stopListening: (() => void) | null = null
  private current: Collector
  /** Whether `current` was started and not stopped since. */
  private running = false

  constructor(
    private readonly backend: HerdrBackendSource,
    private readonly make: Record<HerdrBackend, () => Collector>
  ) {
    this.current = this.collectorFor(backend.current())
  }

  start(ctx: CollectorContext): void | Promise<void> {
    this.ctx = ctx
    this.stopListening?.()
    this.stopListening = this.backend.onChange(() => this.switchOver())
    // Returning at once keeps the Board's start from waiting on Settings; the
    // listener above starts the right herdr once they say which.
    if (!this.backend.known()) return
    this.current = this.collectorFor(this.backend.current())
    this.running = true
    return this.current.start(ctx)
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
    this.ctx = null
    if (this.running) this.current.stop()
    this.running = false
  }

  status(): CollectorStatus {
    if (this.ctx && !this.running) {
      return {
        id: this.id,
        label: this.label,
        mode: this.mode,
        state: 'off',
        message: HERDR_WAITING_FOR_SETTINGS,
        lastEventAt: null,
        lastPollAt: null
      }
    }
    return this.current.status()
  }

  private switchOver(): void {
    const ctx = this.ctx
    if (!ctx) return
    const backend = this.backend.current()
    const next = this.collectorFor(backend)
    if (this.running && next === this.current) return
    if (this.running) this.current.stop()
    this.current = next
    this.running = true
    ctx.log.info(`Now listening to the herdr ${backend} backend`)
    Promise.resolve()
      .then(() => next.start(ctx))
      .catch((error: unknown) => ctx.log.error('The herdr input could not start', error))
      .finally(() => ctx.statusChanged())
  }

  private collectorFor(backend: HerdrBackend): Collector {
    let collector = this.made.get(backend)
    if (!collector) {
      collector = this.make[backend]()
      this.made.set(backend, collector)
    }
    return collector
  }
}
