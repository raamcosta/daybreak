import {
  linkKey,
  ticketKeysIn,
  type BoardEventInput,
  type CollectorStatus,
  type HerdrPaneInfo
} from '@shared/board'
import type { Collector, CollectorContext } from '../../types'
import { repoRegistryFor, type RepoRegistry } from '../git'
import { sessionRegistryFor, type SessionRegistry } from '../claude/registry'
import { frontmostAppFor } from '../mac/frontmost'
import type { CollectorFactory } from '../index'
import { HerdrAppCollector } from './app'
import { HerdrBackendCollector } from './backend'
import { PaneInfoMaker, paneKeys } from './paneInfo'
import { HerdrNotRunning, herdrRequest, herdrSubscribe, type HerdrSubscription } from './connection'
import { SnapshotResult, herdrSocketPath, parseWireEvent, subscriptionsFor } from './protocol'
import { HerdrState, type Effect, type PaneState } from './state'

export { herdrSocketPath } from './protocol'
export { HerdrAppCollector } from './app'
export {
  HerdrBackendCollector,
  herdrBackendLink,
  type HerdrBackendLink,
  type HerdrBackendSource
} from './backend'

/** A switch of workspace, tab and pane comes as a burst of events; send one focus for it. */
export const FOCUS_SETTLE_MS = 150
/** New panes come in groups (a new tab, a split); subscribe to them once. */
export const RESUBSCRIBE_MS = 500
export const RETRY_FIRST_MS = 1000
export const RETRY_MAX_MS = 60_000

export interface HerdrCollectorOptions {
  /** Gets the repo of each pane, so the git input watches its branch. */
  repos: RepoRegistry
  /** Gets the Claude Code session of each pane, so its transcript is read. Unset: not shared. */
  sessions?: SessionRegistry
  /** Unset: found the way the herdr CLI finds it. */
  socketPath?: () => string
  retry?: { firstMs: number; maxMs: number }
  focusSettleMs?: number
  resubscribeMs?: number
}

type Phase = 'connecting' | 'live' | 'not-running' | 'error'

/**
 * Listens to herdr on its socket. It takes a snapshot on start (and after each
 * reconnect), subscribes to changes, and keeps the workspaces, tabs, panes and
 * focus up to date. It sends:
 *
 * - `herdr/focus` when the focused pane changes (a workspace, tab or pane
 *   switch), when the focused pane moves to another folder, and once on start
 *   and after each reconnect;
 * - `herdr/agent-status` when an agent's status changes, with the one before;
 * - `herdr/tab-renamed` and `herdr/pane-closed`;
 * - `herdr/panes`, every pane, on start, after each reconnect and when a pane opens.
 *
 * herdr only reports agent status changes for panes named in the
 * subscription, so a new pane makes it subscribe again (the new connection
 * opens before the old one closes, so nothing is missed). When herdr isn't
 * running it tries again, waiting longer each time, up to a minute.
 */
export class HerdrCollector implements Collector {
  readonly id = 'herdr'
  readonly label = 'herdr'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private state = new HerdrState()
  private phase: Phase = 'connecting'
  private message: string | null = null
  /** Bumped on each connect and on stop, so late callbacks of an old attempt do nothing. */
  private generation = 0
  private subscription: HerdrSubscription | null = null
  private pendingSubscription: HerdrSubscription | null = null
  private subscribedPanes = new Set<string>()
  private retryDelay: number
  private retryTimer: unknown
  private focusTimer: unknown
  private resubscribeTimer: unknown
  private sendFocusAnyway = false
  private lastFocus: { paneId: string; cwd: string | null } | null = null
  private lastEventAt: number | null = null
  private work: Promise<void> = Promise.resolve()
  private readonly infos: PaneInfoMaker

  constructor(private readonly options: HerdrCollectorOptions) {
    this.retryDelay = options.retry?.firstMs ?? RETRY_FIRST_MS
    this.infos = new PaneInfoMaker(options.repos, options.sessions)
  }

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    void this.connect()
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    this.generation++
    this.closeSubscriptions()
    if (ctx) {
      ctx.clock.clearTimeout(this.retryTimer)
      ctx.clock.clearTimeout(this.focusTimer)
      ctx.clock.clearTimeout(this.resubscribeTimer)
    }
  }

  status(): CollectorStatus {
    const base = {
      id: this.id,
      label: this.label,
      mode: this.mode,
      lastEventAt: this.lastEventAt,
      lastPollAt: null
    }
    if (!this.ctx) return { ...base, state: 'off', message: null }
    switch (this.phase) {
      case 'live':
        return { ...base, state: 'live', message: null }
      case 'connecting':
        return { ...base, state: 'off', message: 'Connecting to herdr' }
      case 'not-running':
        return { ...base, state: 'off', message: "herdr isn't running" }
      case 'error':
        return { ...base, state: 'error', message: this.message }
    }
  }

  private socketPath(): string {
    return this.options.socketPath?.() ?? herdrSocketPath()
  }

  private async connect(): Promise<void> {
    const ctx = this.ctx
    if (!ctx) return
    const generation = ++this.generation
    let snapshot
    try {
      const result = await herdrRequest(this.socketPath(), 'session.snapshot', {})
      snapshot = SnapshotResult.parse(result).snapshot
    } catch (error) {
      if (generation === this.generation) this.failed(error)
      return
    }
    if (generation !== this.generation || !this.ctx) return
    this.infos.clear()
    this.handleEffects(this.state.applySnapshot(snapshot))
    this.sendPanes()
    this.sendFocusAnyway = true
    this.scheduleFocus(0)
    this.subscribe(generation, true)
  }

  /** Opens a subscription for the panes known now; it replaces the current one once herdr accepts it. */
  private subscribe(generation: number, first: boolean): void {
    const panes = this.state.paneIds()
    this.pendingSubscription?.close()
    const subscription = herdrSubscribe(this.socketPath(), subscriptionsFor(panes), {
      started: () => {
        if (generation !== this.generation || !this.ctx) return subscription.close()
        if (this.pendingSubscription === subscription) this.pendingSubscription = null
        this.subscription?.close()
        this.subscription = subscription
        this.subscribedPanes = new Set(panes)
        this.retryDelay = this.options.retry?.firstMs ?? RETRY_FIRST_MS
        if (this.phase !== 'live') {
          this.phase = 'live'
          this.message = null
          this.ctx.log.info('Connected to herdr')
          this.ctx.statusChanged()
        }
      },
      message: (message) => {
        if (generation !== this.generation) return
        const event = parseWireEvent(message)
        if (event) this.handleEffects(this.state.apply(event))
        this.scheduleFocus(this.options.focusSettleMs ?? FOCUS_SETTLE_MS)
      },
      closed: (error) => {
        if (generation !== this.generation) return
        if (this.pendingSubscription === subscription) this.pendingSubscription = null
        const current = this.subscription === subscription || (first && !this.subscription)
        if (!current) return
        this.subscription = null
        this.failed(error ?? new Error('herdr closed the connection'))
      }
    })
    this.pendingSubscription = subscription
  }

  private failed(error: unknown): void {
    const ctx = this.ctx
    if (!ctx) return
    this.closeSubscriptions()
    this.generation++
    const notRunning = error instanceof HerdrNotRunning
    const phase: Phase = notRunning ? 'not-running' : 'error'
    const message = notRunning ? null : errorText(error)
    if (phase !== this.phase || message !== this.message) {
      if (notRunning) ctx.log.info("herdr isn't running; trying again later")
      else ctx.log.warn(`Lost herdr: ${message}`)
      this.phase = phase
      this.message = message
      ctx.statusChanged()
    }
    ctx.clock.clearTimeout(this.retryTimer)
    const delay = this.retryDelay
    this.retryDelay = Math.min(delay * 2, this.options.retry?.maxMs ?? RETRY_MAX_MS)
    this.retryTimer = ctx.clock.setTimeout(() => void this.connect(), delay)
  }

  private closeSubscriptions(): void {
    this.subscription?.close()
    this.pendingSubscription?.close()
    this.subscription = null
    this.pendingSubscription = null
  }

  private handleEffects(effects: Effect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'new-pane':
          if (!this.subscribedPanes.has(effect.paneId)) this.scheduleResubscribe()
          this.sendPanes()
          break
        case 'agent-status': {
          const { pane, previous } = effect
          this.later(async () => {
            const info = await this.paneInfo(pane)
            this.send('agent-status', { ...info, previous }, paneKeys(info))
          })
          break
        }
        case 'tab-renamed': {
          const { workspaceId, tabId, label } = effect
          this.later(async () =>
            this.send('tab-renamed', { workspaceId, tabId, label }, ticketKeysIn(label))
          )
          break
        }
        case 'pane-closed': {
          const { workspaceId, tabId, paneId } = effect
          this.later(async () =>
            this.send('pane-closed', { workspaceId, tabId, paneId }, [linkKey.herdrPane(paneId)])
          )
          break
        }
      }
    }
  }

  private scheduleResubscribe(): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(this.resubscribeTimer)
    const generation = this.generation
    this.resubscribeTimer = ctx.clock.setTimeout(() => {
      if (generation === this.generation && this.ctx) this.subscribe(generation, false)
    }, this.options.resubscribeMs ?? RESUBSCRIBE_MS)
  }

  private scheduleFocus(ms: number): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(this.focusTimer)
    this.focusTimer = ctx.clock.setTimeout(() => this.later(() => this.sendFocus()), ms)
  }

  private async sendFocus(): Promise<void> {
    const pane = this.state.focusedPane()
    if (!pane) return
    const last = this.lastFocus
    const changed = !last || last.paneId !== pane.paneId || last.cwd !== pane.cwd
    if (!changed && !this.sendFocusAnyway) return
    this.sendFocusAnyway = false
    this.lastFocus = { paneId: pane.paneId, cwd: pane.cwd }
    const info = await this.paneInfo(pane)
    this.send('focus', info, paneKeys(info))
  }

  /** Also puts each pane's repo in the registry, so git watches its branch. */
  private sendPanes(): void {
    const panes = this.state.panesList()
    this.later(async () => {
      const infos: HerdrPaneInfo[] = []
      for (const pane of panes) infos.push(await this.paneInfo(pane))
      this.send('panes', { panes: infos }, [])
    })
  }

  /** Runs after the work before it, so events go out in the order they happened. */
  private later(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch((error: unknown) => {
      this.ctx?.log.error('Could not handle a herdr change', error)
    })
  }

  private send(kind: string, payload: unknown, keys: string[]): void {
    const ctx = this.ctx
    if (!ctx) return
    this.lastEventAt = ctx.clock.now()
    const event: BoardEventInput = { source: 'herdr', kind, payload, keys: [...new Set(keys)] }
    ctx.emit(event)
  }

  private paneInfo(pane: PaneState): Promise<HerdrPaneInfo> {
    return this.infos.info(pane, {
      workspaceLabel: this.state.workspaceLabel(pane.workspaceId),
      tabLabel: this.state.tabLabel(pane.tabId)
    })
  }
}

export const herdrCollector: CollectorFactory = (env) => {
  const tui = (): HerdrCollector =>
    new HerdrCollector({ repos: repoRegistryFor(env), sessions: sessionRegistryFor(env) })
  if (!env.herdrBackend) return tui()
  return new HerdrBackendCollector(env.herdrBackend, {
    tui,
    app: () =>
      new HerdrAppCollector({
        repos: repoRegistryFor(env),
        sessions: sessionRegistryFor(env),
        frontmost: frontmostAppFor(env)
      })
  })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
