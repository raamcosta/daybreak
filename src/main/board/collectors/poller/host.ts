import type { ClaudeRunRecord } from '@shared/board'
import type { GuardLocation } from '../../../claude'
import { systemClock, type Clock } from '../../types'
import { PollSlot } from './slot'

/** How to start `claude` and other tools (like `gh`) with the login shell's PATH. */
export interface PollEnvironment {
  binary: string
  env: NodeJS.ProcessEnv
}

export interface PollHostDeps {
  /** Finds `claude` and the login shell's PATH. May reject. */
  environment(): Promise<PollEnvironment>
  guard: GuardLocation
  /** When the app's usage limit resets, in ms, while it is hit; else null. */
  usageLimitUntil(): number | null
}

/**
 * What the polled inputs share and need from the rest of the app. The
 * collectors are made before the routine engine exists, so the app connects
 * it later.
 */
export interface PollHost {
  /** null until the app connects it (and always in browser mode). */
  connected(): PollHostDeps | null
  /** The one slot the Claude-based polls take turns in. */
  readonly slot: PollSlot
  /** Every Board run of `claude -p` reports here, so its use can be stored. */
  recordRun(record: ClaudeRunRecord): void
  /** Returns a function that removes the listener. */
  onRun(listener: (record: ClaudeRunRecord) => void): () => void
}

export interface PollHostLink extends PollHost {
  connect(deps: PollHostDeps): void
}

export function createPollHost(clock: Clock = systemClock): PollHostLink {
  let deps: PollHostDeps | null = null
  let listeners: Array<(record: ClaudeRunRecord) => void> = []
  return {
    connected: () => deps,
    slot: new PollSlot({ clock, appLimitUntil: () => deps?.usageLimitUntil() ?? null }),
    recordRun(record) {
      for (const listener of listeners) listener(record)
    },
    onRun(listener) {
      listeners = [...listeners, listener]
      return () => {
        listeners = listeners.filter((each) => each !== listener)
      }
    },
    connect(next) {
      deps = next
    }
  }
}
