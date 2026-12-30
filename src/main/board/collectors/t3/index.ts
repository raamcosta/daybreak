import { basename } from 'node:path'
import {
  T3_ID_PREFIX,
  linkKey,
  type BoardEventInput,
  type CollectorStatus,
  type HerdrPaneInfo
} from '@shared/board'
import type { CollectorFactory } from '..'
import {
  defaultT3Deps,
  listThreads,
  sessionOfThread,
  type T3Deps,
  type T3Thread
} from '../../../terminal/t3Cli'
import type { Collector, CollectorContext } from '../../types'
import { sessionRegistryFor } from '../claude/registry'
import { repoRegistryFor } from '../git'
import { paneKeys, PaneInfoMaker } from '../herdr/paneInfo'
import type { PaneState } from '../herdr/state'
import { frontmostAppFor, type FocusedWindow, type FrontmostApp } from '../mac/frontmost'
import type { RepoRegistry } from '../git'
import type { SessionRegistry } from '../claude/registry'

export const T3_BUNDLE_ID = 'com.t3tools.t3code'
/** The CLI has no events, so the threads are read this often. */
export const T3_POLL_MS = 3000
export const T3_NOT_RUNNING = "T3 Code isn't running"
export const T3_NO_PROJECTS = 'No T3 projects in Settings'

/** The folders T3 Code owns, from Settings. The app sets it once they load, and on each change. */
export interface T3ProjectsLink {
  current(): string[]
  use(folders: string[]): void
}

export function t3ProjectsLink(initial: string[] = []): T3ProjectsLink {
  let folders = initial
  return {
    current: () => folders,
    use: (next) => {
      folders = next
    }
  }
}

export interface T3CollectorOptions {
  t3: T3Deps
  projects: () => string[]
  repos: RepoRegistry
  sessions?: SessionRegistry
  frontmost?: FrontmostApp
  pollMs?: number
}

type Phase = 'off' | 'live' | 'not-running' | 'no-projects'

/**
 * Listens to T3 Code and sends the same `herdr/*` events as the herdr
 * inputs, so the Board treats a thread like a pane running Claude: each
 * thread is a pane in a tab of its own, in a workspace named after its
 * group (else its project's folder). Ids start with `t3:`. A settled thread
 * counts as a closed pane.
 *
 * The open thread is read from T3's window title ("<project> / <thread>"),
 * which the Mac input shares while T3 Code is in front.
 */
export class T3Collector implements Collector {
  readonly id = 't3'
  readonly label = 'T3 Code'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private phase: Phase = 'off'
  private message: string | null = null
  private timer: unknown = null
  private reading = false
  private generation = 0
  private panes = new Map<string, HerdrPaneInfo>()
  private loaded = false
  private lastFocus: string | null = null
  private lastEventAt: number | null = null
  private stopListening: (() => void) | null = null
  private readonly infos: PaneInfoMaker

  constructor(private readonly options: T3CollectorOptions) {
    this.infos = new PaneInfoMaker(options.repos, options.sessions)
  }

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.generation++
    this.stopListening?.()
    this.stopListening =
      this.options.frontmost?.onWindowChange((window) => this.sendFocus(window)) ?? null
    this.timer = ctx.clock.setInterval(() => void this.read(), this.options.pollMs ?? T3_POLL_MS)
    void this.read()
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    this.generation++
    this.stopListening?.()
    this.stopListening = null
    if (ctx && this.timer !== null) ctx.clock.clearInterval(this.timer)
    this.timer = null
    this.phase = 'off'
  }

  status(): CollectorStatus {
    const base = {
      id: this.id,
      label: this.label,
      mode: this.mode,
      lastEventAt: this.lastEventAt,
      lastPollAt: null
    }
    switch (this.phase) {
      case 'live':
        return { ...base, state: 'live', message: null }
      case 'off':
        return { ...base, state: 'off', message: null }
      case 'no-projects':
        return { ...base, state: 'off', message: T3_NO_PROJECTS }
      case 'not-running':
        return { ...base, state: 'off', message: this.message ?? T3_NOT_RUNNING }
    }
  }

  /** Reads every project's threads and sends what changed. */
  private async read(): Promise<void> {
    const ctx = this.ctx
    if (!ctx || this.reading) return
    const generation = this.generation
    this.reading = true
    try {
      const folders = this.options.projects()
      if (folders.length === 0) {
        if (this.loaded) this.replace(new Map())
        return this.setPhase('no-projects', null)
      }
      const found = new Map<string, HerdrPaneInfo>()
      for (const folder of folders) {
        for (const thread of await listThreads(this.options.t3, folder)) {
          if (thread.settled) continue
          const info = await this.infoOf(thread, folder)
          found.set(info.paneId, info)
        }
      }
      if (generation !== this.generation) return
      this.setPhase('live', null)
      this.replace(found)
      this.sendFocus(this.options.frontmost?.window() ?? null)
    } catch (error) {
      if (generation !== this.generation) return
      // Its panes stay as they were: a T3 that stopped answering for a moment closed nothing.
      this.setPhase('not-running', error instanceof Error ? error.message : String(error))
    } finally {
      this.reading = false
    }
  }

  /** Sends what changed since the last read: statuses, closed threads, and the list when it changed. */
  private replace(found: Map<string, HerdrPaneInfo>): void {
    const before = this.panes
    let listChanged = !this.loaded || before.size !== found.size
    for (const [paneId, old] of before) {
      const now = found.get(paneId)
      if (!now) {
        this.send('pane-closed', { workspaceId: old.workspaceId, tabId: old.tabId, paneId }, [
          ...paneKeys(old)
        ])
        listChanged = true
        continue
      }
      if (now.tabLabel && now.tabLabel !== old.tabLabel) {
        this.send(
          'tab-renamed',
          { workspaceId: now.workspaceId, tabId: now.tabId, label: now.tabLabel },
          // A thread is its own tab, so its keys say which card the new name is for.
          [
            ...paneKeys(now),
            ...(now.agentSessionId ? [linkKey.claudeSession(now.agentSessionId)] : [])
          ]
        )
      }
      if (now.agentStatus !== old.agentStatus) {
        this.send('agent-status', { ...now, previous: old.agentStatus }, paneKeys(now))
      }
      if (
        JSON.stringify({ ...now, agentStatus: null }) !==
        JSON.stringify({ ...old, agentStatus: null })
      ) {
        listChanged = true
      }
    }
    for (const [paneId, now] of found) {
      if (before.has(paneId)) continue
      listChanged = true
      if (this.loaded) this.send('agent-status', { ...now, previous: null }, paneKeys(now))
    }
    this.panes = found
    this.loaded = true
    if (listChanged) this.send('panes', { panes: [...found.values()], host: 't3' }, [])
  }

  /** The thread T3's window shows, when T3 Code is in front and its title names a known thread. */
  private sendFocus(window: FocusedWindow | null): void {
    if (!this.ctx || window?.bundleId !== T3_BUNDLE_ID || !window.title) return
    const pane = threadInTitle(window.title, [...this.panes.values()])
    if (!pane || pane.paneId === this.lastFocus) return
    this.lastFocus = pane.paneId
    this.send('focus', pane, paneKeys(pane))
  }

  private readonly unknownWords = new Set<string>()

  private async infoOf(thread: T3Thread, folder: string): Promise<HerdrPaneInfo> {
    if (!thread.waitingForInput && !(thread.status in T3_STATUSES)) {
      if (!this.unknownWords.has(thread.status)) {
        this.unknownWords.add(thread.status)
        this.ctx?.log.warn(
          `T3 Code said a thread is "${thread.status}", a status the Board doesn't know`
        )
      }
    }
    const pane: PaneState = {
      paneId: `${T3_ID_PREFIX}${thread.threadId}`,
      workspaceId: `${T3_ID_PREFIX}${thread.group?.id ?? thread.projectId}`,
      // A thread is one piece of work, as a herdr tab is: each is its own tab.
      tabId: `${T3_ID_PREFIX}${thread.threadId}`,
      cwd: folder,
      agent: 'claude',
      agentStatus: statusOf(thread),
      title: thread.title,
      label: thread.title,
      agentSessionId: await sessionOfThread(this.options.t3, thread.threadId)
    }
    return this.infos.info(pane, {
      workspaceLabel: thread.group?.name ?? basename(folder),
      tabLabel: thread.title
    })
  }

  private setPhase(phase: Phase, message: string | null): void {
    if (phase === this.phase && message === this.message) return
    this.phase = phase
    this.message = message
    this.ctx?.statusChanged()
  }

  private send(kind: string, payload: unknown, keys: string[]): void {
    const ctx = this.ctx
    if (!ctx) return
    this.lastEventAt = ctx.clock.now()
    const event: BoardEventInput = { source: 'herdr', kind, payload, keys: [...new Set(keys)] }
    ctx.emit(event)
  }
}

/**
 * T3's own words for a thread's state, in herdr's. A run goes through
 * `queued`, `preparing` and `starting` before `running`, and is `waiting`
 * while background work it started goes on: all of that is working.
 */
const T3_STATUSES: Record<string, NonNullable<HerdrPaneInfo['agentStatus']>> = {
  queued: 'working',
  preparing: 'working',
  starting: 'working',
  running: 'working',
  waiting: 'working',
  completed: 'done',
  failed: 'done',
  cancelled: 'done',
  interrupted: 'done',
  idle: 'idle'
}

export function statusOf(thread: T3Thread): HerdrPaneInfo['agentStatus'] {
  if (thread.waitingForInput) return 'blocked'
  return T3_STATUSES[thread.status] ?? 'unknown'
}

/**
 * The thread a T3 window title names: "<project> / <thread title>". Titles
 * may repeat; then none is picked, since a wrong focus is worse than none.
 */
export function threadInTitle(title: string, panes: HerdrPaneInfo[]): HerdrPaneInfo | null {
  const cut = title.indexOf(' / ')
  if (cut < 0) return null
  const name = title.slice(cut + 3).trim()
  const matches = panes.filter((pane) => pane.paneLabel?.trim() === name)
  return matches.length === 1 ? matches[0] : null
}

export const t3Collector: CollectorFactory = (env) =>
  new T3Collector({
    t3: defaultT3Deps(env.t3SessionsDir ?? ''),
    projects: () => env.t3Projects?.current() ?? [],
    repos: repoRegistryFor(env),
    sessions: sessionRegistryFor(env),
    frontmost: frontmostAppFor(env)
  })
