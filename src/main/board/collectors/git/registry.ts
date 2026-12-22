import { resolve } from 'node:path'
import type { CollectorEnv } from '../index'

/**
 * The repos the Board has seen at runtime (for now: the repos of herdr panes).
 * The herdr input adds to it and the git input watches what is in it, so a
 * repo I work in gets its branch watched without being listed in settings.
 */
export class RepoRegistry {
  private readonly repos = new Set<string>()
  private readonly listeners = new Set<(repoPath: string) => void>()

  /** Adds a repo folder. Tells the listeners only the first time. */
  add(repoPath: string): void {
    const path = resolve(repoPath)
    if (this.repos.has(path)) return
    this.repos.add(path)
    for (const listener of [...this.listeners]) listener(path)
  }

  list(): string[] {
    return [...this.repos]
  }

  /** Returns a function that removes the listener. */
  onAdd(listener: (repoPath: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

const registries = new WeakMap<CollectorEnv, RepoRegistry>()

/**
 * The one registry for the collectors made from this env, so the herdr and
 * git factories share it without a global for the whole app.
 */
export function repoRegistryFor(env: CollectorEnv): RepoRegistry {
  let registry = registries.get(env)
  if (!registry) {
    registry = new RepoRegistry()
    registries.set(env, registry)
  }
  return registry
}
