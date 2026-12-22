import type { CollectorEnv } from '../index'

/**
 * The Claude Code sessions running in herdr panes. The herdr input adds each
 * session id it sees and the Claude sessions input reads their transcripts,
 * so neither has to know how the other works.
 */
export class SessionRegistry {
  private readonly sessions = new Set<string>()
  private readonly listeners = new Set<(sessionId: string) => void>()

  /** Tells the listeners only the first time. */
  add(sessionId: string): void {
    if (this.sessions.has(sessionId)) return
    this.sessions.add(sessionId)
    for (const listener of [...this.listeners]) listener(sessionId)
  }

  list(): string[] {
    return [...this.sessions]
  }

  /** Returns a function that removes the listener. */
  onAdd(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

const registries = new WeakMap<CollectorEnv, SessionRegistry>()

/** The one registry for the collectors made from this env, as for the repos. */
export function sessionRegistryFor(env: CollectorEnv): SessionRegistry {
  let registry = registries.get(env)
  if (!registry) {
    registry = new SessionRegistry()
    registries.set(env, registry)
  }
  return registry
}
