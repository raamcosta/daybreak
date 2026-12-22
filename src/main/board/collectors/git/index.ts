import { existsSync, watch, type FSWatcher } from 'node:fs'
import { linkKey, ticketKeysIn, type CollectorStatus, type GitBranch } from '@shared/board'
import { expandHome } from '../../paths'
import type { Collector, CollectorContext } from '../../types'
import type { CollectorFactory } from '../index'
import { RepoRegistry, repoRegistryFor } from './registry'
import { readHead, repoName, resolveGitDir } from './repo'

export { RepoRegistry, repoRegistryFor } from './registry'
export { findRepoRoot, readBranch, readHead, repoName, resolveGitDir } from './repo'

/** Git writes `HEAD` through a lock file, so wait for the burst to end before reading it. */
export const GIT_SETTLE_MS = 100
/** How often watched repos are checked to still exist, and missing ones looked for again. */
export const GIT_RETRY_MS = 60_000

export interface GitCollectorOptions {
  /** Repos seen at runtime; watched as well as `settings.watchedRepos`. */
  repos: RepoRegistry
  settleMs?: number
  retryMs?: number
}

interface Watched {
  gitDir: string
  watcher: FSWatcher
  /** The last branch seen. A detached HEAD leaves it as it was. */
  branch: string | null
  timer?: unknown
}

/**
 * Watches `HEAD` of each repo in `settings.watchedRepos` and in the runtime
 * registry, and sends `git/branch` when a repo moves to another branch.
 *
 * - It watches the real git folder (a worktree's `.git` file points to it),
 *   not the `HEAD` file itself: git replaces `HEAD` by renaming a lock file,
 *   which ends a watch on the old file.
 * - A detached HEAD is skipped: the repo keeps its last branch, and nothing is
 *   sent until it is on a named branch again. A rebase reports the branch
 *   being rebased, so it sends nothing either.
 * - Nothing is sent on start: the first read of each repo is the baseline.
 * - Every minute it checks that each watched repo still exists (deleting a
 *   folder sends no watch event), and looks again for the ones not found.
 */
export class GitCollector implements Collector {
  readonly id = 'git'
  readonly label = 'Git branch'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private readonly watched = new Map<string, Watched>()
  private readonly arming = new Set<string>()
  private readonly missing = new Set<string>()
  private readonly cleanups: (() => void)[] = []
  private retryTimer: unknown
  private lastEventAt: number | null = null

  constructor(private readonly options: GitCollectorOptions) {}

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.cleanups.push(this.options.repos.onAdd(() => this.sync()))
    this.cleanups.push(ctx.onSettingsChange(() => this.sync()))
    this.retryTimer = ctx.clock.setInterval(
      () => this.recheck(),
      this.options.retryMs ?? GIT_RETRY_MS
    )
    this.sync()
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    if (ctx && this.retryTimer !== undefined) ctx.clock.clearInterval(this.retryTimer)
    for (const path of [...this.watched.keys()]) this.disarm(path, ctx)
    this.missing.clear()
    this.arming.clear()
  }

  status(): CollectorStatus {
    const count = this.watched.size
    const notFound = this.missing.size
    const parts = [count === 0 ? 'No repos to watch yet' : `Watching ${plural(count, 'repo')}`]
    if (notFound > 0) parts.push(`${plural(notFound, 'repo')} not found`)
    return {
      id: this.id,
      label: this.label,
      mode: this.mode,
      state: this.ctx ? 'live' : 'off',
      lastEventAt: this.lastEventAt,
      lastPollAt: null,
      message: parts.join(', ')
    }
  }

  /** The repo folders it should watch now. */
  private wanted(): Set<string> {
    const fromSettings = this.ctx?.settings().watchedRepos ?? []
    return new Set([...fromSettings.map(expandHome), ...this.options.repos.list()])
  }

  private sync(): void {
    const ctx = this.ctx
    if (!ctx) return
    const wanted = this.wanted()
    for (const path of [...this.watched.keys()]) if (!wanted.has(path)) this.disarm(path, ctx)
    for (const path of [...this.missing]) if (!wanted.has(path)) this.missing.delete(path)
    for (const path of wanted) {
      if (!this.watched.has(path) && !this.missing.has(path)) void this.arm(path)
    }
  }

  /** Deleting a folder sends no watch event, so check the watched ones are still there. */
  private recheck(): void {
    for (const [path, entry] of [...this.watched]) {
      if (!existsSync(entry.gitDir)) {
        this.ctx?.log.info(`${path} is no longer a repo; watching it stopped`)
        this.disarm(path, this.ctx)
        this.notFound(path)
      }
    }
    for (const path of [...this.missing]) {
      this.missing.delete(path)
      void this.arm(path)
    }
  }

  private async arm(path: string): Promise<void> {
    const ctx = this.ctx
    if (!ctx || this.arming.has(path) || this.watched.has(path)) return
    this.arming.add(path)
    try {
      const gitDir = await resolveGitDir(path)
      const head = gitDir ? await readHead(gitDir) : null
      if (this.ctx !== ctx || !this.arming.has(path)) return
      if (!gitDir || !head) {
        this.notFound(path)
        return
      }
      const watcher = watch(gitDir, (_event, filename) => {
        if (filename === null || filename === 'HEAD') this.schedule(path)
      })
      watcher.on('error', () => {
        this.disarm(path, this.ctx)
        this.notFound(path)
      })
      this.watched.set(path, { gitDir, watcher, branch: head.branch })
      ctx.statusChanged()
    } catch (error) {
      ctx.log.warn(`Could not watch ${path}`, error)
      this.notFound(path)
    } finally {
      this.arming.delete(path)
    }
  }

  private disarm(path: string, ctx: CollectorContext | null): void {
    const entry = this.watched.get(path)
    if (!entry) return
    this.watched.delete(path)
    if (entry.timer !== undefined) ctx?.clock.clearTimeout(entry.timer)
    try {
      entry.watcher.close()
    } catch {
      // Already closed.
    }
    ctx?.statusChanged()
  }

  private notFound(path: string): void {
    if (!this.ctx || !this.wanted().has(path)) return
    this.missing.add(path)
    this.ctx.statusChanged()
  }

  private schedule(path: string): void {
    const ctx = this.ctx
    const entry = this.watched.get(path)
    if (!ctx || !entry) return
    if (entry.timer !== undefined) ctx.clock.clearTimeout(entry.timer)
    entry.timer = ctx.clock.setTimeout(() => {
      entry.timer = undefined
      void this.check(path)
    }, this.options.settleMs ?? GIT_SETTLE_MS)
  }

  private async check(path: string): Promise<void> {
    const ctx = this.ctx
    const entry = this.watched.get(path)
    if (!ctx || !entry) return
    const head = await readHead(entry.gitDir)
    if (this.ctx !== ctx || this.watched.get(path) !== entry) return
    if (!head) {
      // HEAD is gone: the repo was deleted, unless git is midway through a write.
      if (!(await resolveGitDir(path))) {
        ctx.log.info(`${path} is no longer a repo; watching it stopped`)
        this.disarm(path, ctx)
        this.notFound(path)
      }
      return
    }
    if (head.branch === null || head.branch === entry.branch) return
    const previous = entry.branch
    entry.branch = head.branch
    const payload: GitBranch = {
      repoPath: path,
      repoName: repoName(path),
      branch: head.branch,
      previous
    }
    this.lastEventAt = ctx.clock.now()
    ctx.emit({
      source: 'git',
      kind: 'branch',
      payload,
      keys: [linkKey.branch(path, head.branch), ...ticketKeysIn(head.branch)]
    })
    ctx.statusChanged()
  }
}

export const gitCollector: CollectorFactory = (env) =>
  new GitCollector({ repos: repoRegistryFor(env) })

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}
