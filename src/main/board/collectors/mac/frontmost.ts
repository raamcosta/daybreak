import type { CollectorEnv } from '../index'

/**
 * The app in front, by bundle id. The Mac input sets it and other inputs read
 * it (the Herdr app input only asks the app for its focus while it is in
 * front), so neither has to know how the other works.
 */
export class FrontmostApp {
  private bundleId: string | null = null
  private readonly listeners = new Set<(bundleId: string | null) => void>()

  /** null while not known, e.g. when the Mac input isn't running. */
  current(): string | null {
    return this.bundleId
  }

  set(bundleId: string | null): void {
    if (bundleId === this.bundleId) return
    this.bundleId = bundleId
    for (const listener of [...this.listeners]) listener(bundleId)
  }

  /** Returns a function that removes the listener. */
  onChange(listener: (bundleId: string | null) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

const shared = new WeakMap<CollectorEnv, FrontmostApp>()

/** The one for the collectors made from this env, as for the repos. */
export function frontmostAppFor(env: CollectorEnv): FrontmostApp {
  let frontmost = shared.get(env)
  if (!frontmost) {
    frontmost = new FrontmostApp()
    shared.set(env, frontmost)
  }
  return frontmost
}
