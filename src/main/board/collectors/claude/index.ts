import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import {
  linkKey,
  ticketKeysIn,
  type ClaudeSession,
  type ClaudeSessionRepo,
  type CollectorStatus
} from '@shared/board'
import type { Collector, CollectorContext } from '../../types'
import { findRepoRoot, readBranch, repoRegistryFor, type RepoRegistry } from '../git'
import type { CollectorFactory } from '../index'
import { SessionRegistry, sessionRegistryFor } from './registry'
import { TranscriptState, type Touch } from './transcript'

export { SessionRegistry, sessionRegistryFor } from './registry'
export { TranscriptState, commandFolders } from './transcript'

/** Claude Code writes a turn in many small appends; read once they settle. */
export const CLAUDE_SETTLE_MS = 1000
/** On start only the end of a transcript is read: enough for the latest messages and tool calls. */
export const TAIL_BYTES = 2 * 1024 * 1024
/** How often to look again for a transcript not found yet: a new session writes its file a bit later. */
export const FIND_RETRY_MS = 30_000
const MAX_REPOS = 4
/** An edit says more about the work than a read. */
const EDIT_WEIGHT = 3

export interface ClaudeSessionsOptions {
  sessions: SessionRegistry
  /** The repos the sessions work in go here, so the git input watches their branches. */
  repos: RepoRegistry
  /** Unset: `~/.claude/projects`. */
  projectsDir?: string
  settleMs?: number
  findRetryMs?: number
  tailBytes?: number
}

interface Tracked {
  sessionId: string
  path: string
  offset: number
  partial: string
  state: TranscriptState
  watcher: FSWatcher | null
  timer: unknown
  busy: boolean
  again: boolean
  lastSent: string | null
}

/**
 * Reads the transcripts of the Claude Code sessions in herdr panes, so the
 * Board knows what each session is about, not only its tab name or the
 * branch of the folder it runs in. It only reads `~/.claude/projects`, never
 * writes there. It watches each transcript and reads only what was added,
 * then sends `claude/session` when the summary changes.
 */
export class ClaudeSessionsCollector implements Collector {
  readonly id = 'claude'
  readonly label = 'Claude sessions'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private readonly tracked = new Map<string, Tracked>()
  private readonly missing = new Set<string>()
  private readonly roots = new Map<string, Promise<string | null>>()
  /** The first reads, one after another. */
  private firstReads: Promise<void> = Promise.resolve()
  private offAdd: (() => void) | null = null
  private retryTimer: unknown
  private lastEventAt: number | null = null
  private message: string | null = null

  constructor(private readonly options: ClaudeSessionsOptions) {}

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.offAdd = this.options.sessions.onAdd((sessionId) => this.want(sessionId))
    for (const sessionId of this.options.sessions.list()) this.want(sessionId)
    this.retryTimer = ctx.clock.setInterval(() => {
      for (const sessionId of [...this.missing]) void this.find(sessionId)
    }, this.options.findRetryMs ?? FIND_RETRY_MS)
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    this.offAdd?.()
    this.offAdd = null
    for (const tracked of this.tracked.values()) {
      tracked.watcher?.close()
      ctx?.clock.clearTimeout(tracked.timer)
    }
    this.tracked.clear()
    this.missing.clear()
    ctx?.clock.clearInterval(this.retryTimer)
  }

  status(): CollectorStatus {
    return {
      id: this.id,
      label: this.label,
      mode: this.mode,
      state: !this.ctx ? 'off' : this.message ? 'error' : 'live',
      lastEventAt: this.lastEventAt,
      lastPollAt: null,
      message: this.message
    }
  }

  private projectsDir(): string {
    return this.options.projectsDir ?? join(homedir(), '.claude', 'projects')
  }

  private want(sessionId: string): void {
    if (!this.ctx || this.tracked.has(sessionId) || this.missing.has(sessionId)) return
    this.missing.add(sessionId)
    void this.find(sessionId)
  }

  private async find(sessionId: string): Promise<void> {
    const path = await this.locate(sessionId)
    if (!path || !this.ctx || this.tracked.has(sessionId)) return
    this.missing.delete(sessionId)
    const tracked: Tracked = {
      sessionId,
      path,
      offset: 0,
      partial: '',
      state: new TranscriptState(),
      watcher: null,
      timer: undefined,
      busy: false,
      again: false,
      lastSent: null
    }
    this.tracked.set(sessionId, tracked)
    try {
      tracked.watcher = watch(path, () => this.schedule(tracked))
      tracked.watcher.on('error', () => {
        tracked.watcher?.close()
        tracked.watcher = null
      })
    } catch (error) {
      this.ctx.log.warn(`Could not watch the transcript of session ${sessionId}`, error)
    }
    this.read(tracked)
  }

  /** The session's transcript, in whichever project folder Claude Code put it. */
  private async locate(sessionId: string): Promise<string | null> {
    const root = this.projectsDir()
    let folders: string[]
    try {
      folders = await readdir(root)
    } catch {
      this.setMessage('No Claude Code transcripts folder')
      return null
    }
    this.setMessage(null)
    for (const folder of folders) {
      const path = join(root, folder, `${sessionId}.jsonl`)
      try {
        if ((await stat(path)).isFile()) return path
      } catch {
        // Not in this project.
      }
    }
    return null
  }

  private schedule(tracked: Tracked): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(tracked.timer)
    tracked.timer = ctx.clock.setTimeout(
      () => this.read(tracked),
      this.options.settleMs ?? CLAUDE_SETTLE_MS
    )
  }

  /** One read at a time per transcript; a change during a read reads again after. */
  private read(tracked: Tracked): void {
    if (tracked.busy) {
      tracked.again = true
      return
    }
    tracked.busy = true
    void this.readInTurn(tracked)
      .catch((error: unknown) => {
        this.ctx?.log.warn(`Could not read the transcript of session ${tracked.sessionId}`, error)
      })
      .finally(() => {
        tracked.busy = false
        if (tracked.again && this.ctx) {
          tracked.again = false
          this.read(tracked)
        }
      })
  }

  /**
   * A first read can be megabytes, and at launch every open session has one. Done together they
   * freeze the app, so they take turns, with room for other work in between.
   */
  private readInTurn(tracked: Tracked): Promise<void> {
    if (tracked.offset > 0) return this.readNew(tracked)
    const turn = this.firstReads.then(() => (this.ctx ? this.readNew(tracked) : undefined))
    this.firstReads = turn
      .catch(() => {})
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
    return turn
  }

  private async readNew(tracked: Tracked): Promise<void> {
    const size = (await stat(tracked.path)).size
    if (size < tracked.offset) {
      // Rewritten from the start: read it again.
      tracked.offset = 0
      tracked.partial = ''
      tracked.state = new TranscriptState()
    }
    if (size === tracked.offset) return
    const tail = this.options.tailBytes ?? TAIL_BYTES
    const from = tracked.offset === 0 && size > tail ? size - tail : tracked.offset
    const skipFirst = from > 0 && tracked.offset === 0
    const file = await open(tracked.path, 'r')
    let text: string
    try {
      const buffer = Buffer.alloc(size - from)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, from)
      text = buffer.subarray(0, bytesRead).toString('utf8')
      tracked.offset = from + bytesRead
    } finally {
      await file.close()
    }
    const lines = (tracked.partial + text).split('\n')
    tracked.partial = lines.pop() ?? ''
    // A read from the middle starts inside a line.
    if (skipFirst) lines.shift()
    for (const line of lines) if (line.trim()) tracked.state.add(line)
    await this.send(tracked)
  }

  private async send(tracked: Tracked): Promise<void> {
    const ctx = this.ctx
    if (!ctx) return
    const { state } = tracked
    const repos = await this.reposOf(state.touches)
    const summary: ClaudeSession = {
      sessionId: tracked.sessionId,
      title: state.title,
      prompts: [...state.prompts],
      cwd: state.cwd,
      repos,
      links: [...state.promptLinks],
      entrypoint: state.entrypoint,
      updatedAt: state.updatedAt
    }
    const keys = [
      linkKey.claudeSession(tracked.sessionId),
      ...repos
        .filter((repo) => repo.edits > 0 && repo.branch)
        .map((repo) => linkKey.branch(repo.repoPath, repo.branch as string)),
      ...ticketKeysIn(summary.title ?? ''),
      ...summary.links
    ]
    // updatedAt changes with every line, so it alone is no reason to send.
    const sig = JSON.stringify({ ...summary, updatedAt: 0 })
    if (sig === tracked.lastSent || !this.ctx) return
    tracked.lastSent = sig
    for (const repo of repos) this.options.repos.add(repo.repoPath)
    this.lastEventAt = ctx.clock.now()
    ctx.emit({
      id: `claude:${tracked.sessionId}:${createHash('sha1').update(sig).digest('hex').slice(0, 12)}`,
      source: 'claude',
      kind: 'session',
      payload: summary,
      keys: [...new Set(keys)]
    })
  }

  /** The repos the tool calls touched, most worked-in first. Claude Code's own files don't count. */
  private async reposOf(touches: Touch[]): Promise<ClaudeSessionRepo[]> {
    const home = homedir()
    const own = join(home, '.claude') + sep
    const byRepo = new Map<string, ClaudeSessionRepo>()
    for (const touch of touches) {
      if (touch.path.startsWith(own)) continue
      const root = await this.rootOf(touch.path)
      if (!root || root === home) continue
      const repo = byRepo.get(root) ?? {
        repoPath: root,
        branch: null,
        edits: 0,
        touches: 0,
        lastAt: 0
      }
      if (touch.kind === 'edit') repo.edits++
      else repo.touches++
      repo.lastAt = Math.max(repo.lastAt, touch.at)
      byRepo.set(root, repo)
    }
    const score = (repo: ClaudeSessionRepo): number => repo.edits * EDIT_WEIGHT + repo.touches
    const top = [...byRepo.values()]
      .sort((a, b) => score(b) - score(a) || b.lastAt - a.lastAt)
      .slice(0, MAX_REPOS)
    for (const repo of top) repo.branch = await readBranch(repo.repoPath).catch(() => null)
    return top
  }

  private rootOf(path: string): Promise<string | null> {
    let found = this.roots.get(path)
    if (!found) {
      found = findRepoRoot(path).catch(() => null)
      this.roots.set(path, found)
    }
    return found
  }

  private setMessage(message: string | null): void {
    if (message === this.message) return
    this.message = message
    this.ctx?.statusChanged()
  }
}

export const claudeSessionsCollector: CollectorFactory = (env) =>
  new ClaudeSessionsCollector({
    sessions: sessionRegistryFor(env),
    repos: repoRegistryFor(env)
  })
