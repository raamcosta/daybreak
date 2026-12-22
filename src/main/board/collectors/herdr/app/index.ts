import {
  linkKey,
  ticketKeysIn,
  type BoardEventInput,
  type CollectorStatus,
  type HerdrPaneInfo
} from '@shared/board'
import type { Collector, CollectorContext } from '../../../types'
import type { SessionRegistry } from '../../claude/registry'
import type { RepoRegistry } from '../../git'
import type { FrontmostApp } from '../../mac/frontmost'
import { PaneInfoMaker, paneKeys } from '../paneInfo'
import type { Effect, PaneState } from '../state'
import { HerdrAppNotRunning, systemHerdrAppCli, type EventStream, type HerdrAppCli } from './cli'
import { APP_DOC, parseCoreLine, parseFocus, parseLayout } from './protocol'
import { HerdrAppState } from './state'

export { HerdrAppNotRunning, systemHerdrAppCli, type EventStream, type HerdrAppCli } from './cli'

export const HERDR_APP_BUNDLE_ID = 'dev.herdr.app'
/** Clicks in the app send no event, so its focus is read this often while it is in front. */
export const FOCUS_POLL_MS = 500
/** A change of spaces or tabs can come as a few document events; read the layout once for them. */
export const LAYOUT_SETTLE_MS = 100
/** Reads the layout this often anyway, to notice the app has quit (its terminals live on without it). */
export const LAYOUT_CHECK_MS = 60_000
export const RETRY_FIRST_MS = 1000
export const RETRY_MAX_MS = 60_000

export const HERDR_APP_NOT_RUNNING = "The Herdr app isn't running"

export interface HerdrAppCollectorOptions {
  /** Gets the repo of each pane, so the git input watches its branch. */
  repos: RepoRegistry
  /** Gets the Claude Code session of each pane, so its transcript is read. Unset: not shared. */
  sessions?: SessionRegistry
  /** Unset, or while it doesn't know: the focus is read as if the app were in front. */
  frontmost?: FrontmostApp
  /** Unset: the real CLIs, found as `programPath` finds them. */
  cli?: HerdrAppCli
  retry?: { firstMs: number; maxMs: number }
  focusPollMs?: number
  layoutSettleMs?: number
  layoutCheckMs?: number
}

type Phase = 'connecting' | 'live' | 'not-running' | 'error'

/**
 * Listens to the Herdr desktop app and sends the same `herdr/*` events as the
 * input for herdr in a terminal. Three read-only sources make up the picture:
 *
 * - `herdr-app ls`: spaces, tabs and the pane of each terminal. Read on start,
 *   when `hc events` says the app's document changed, and once a minute.
 * - `hc events`: each terminal's status, title, folder and labels, live. When
 *   it stops, it starts again after 1, 2, 4… s, up to a minute.
 * - `herdr-app status`: the focused pane. Clicks send no event, so it is read
 *   twice a second, but only while the app is in front, and once on start.
 *
 * A Claude Code hook labels each terminal with its session and folder. The
 * labels stay after Claude exits, so they only count while Claude Code is the
 * terminal's status app.
 */
export class HerdrAppCollector implements Collector {
  readonly id = 'herdr'
  readonly label = 'herdr'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private readonly state = new HerdrAppState()
  private readonly cli: HerdrAppCli
  private readonly infos: PaneInfoMaker
  private phase: Phase = 'connecting'
  private message: string | null = null
  /** Bumped on each connect and on stop, so late callbacks of an old attempt do nothing. */
  private generation = 0
  private stream: EventStream | null = null
  private snapshotSeen = false
  private retryDelay: number
  private retryTimer: unknown
  private layoutTimer: unknown
  private layoutCheckTimer: unknown
  private pollTimer: unknown = null
  private readingLayout = false
  private layoutAgain = false
  private readingFocus = false
  private sendFocusAnyway = false
  private lastFocus: { paneId: string; cwd: string | null } | null = null
  private lastWarning: string | null = null
  private lastEventAt: number | null = null
  private stopListening: (() => void) | null = null
  private work: Promise<void> = Promise.resolve()

  constructor(private readonly options: HerdrAppCollectorOptions) {
    this.retryDelay = options.retry?.firstMs ?? RETRY_FIRST_MS
    this.cli = options.cli ?? systemHerdrAppCli()
    this.infos = new PaneInfoMaker(options.repos, options.sessions)
  }

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.phase = 'connecting'
    this.stopListening?.()
    this.stopListening = this.options.frontmost?.onChange(() => this.updatePolling()) ?? null
    void this.connect()
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    this.generation++
    this.stopListening?.()
    this.stopListening = null
    this.stream?.stop()
    this.stream = null
    if (ctx) this.clearTimers(ctx)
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
        return { ...base, state: 'off', message: 'Connecting to the Herdr app' }
      case 'not-running':
        return { ...base, state: 'off', message: HERDR_APP_NOT_RUNNING }
      case 'error':
        return { ...base, state: 'error', message: this.message }
    }
  }

  private async connect(): Promise<void> {
    if (!this.ctx) return
    const generation = ++this.generation
    let layout
    try {
      layout = parseLayout(await this.cli.read('ls'))
    } catch (error) {
      if (generation === this.generation) this.failed(error)
      return
    }
    if (generation !== this.generation || !this.ctx) return
    this.infos.clear()
    this.snapshotSeen = false
    this.handleEffects(this.state.applyLayout(layout))
    const stream = this.cli.events((line) => {
      if (generation === this.generation) this.handleLine(generation, line)
    })
    this.stream = stream
    stream.onExit((reason) => {
      if (generation !== this.generation) return
      this.stream = null
      this.failed(new Error(`hc events stopped (${reason})`))
    })
  }

  private handleLine(generation: number, text: string): void {
    const line = parseCoreLine(text)
    if (!line) return
    switch (line.kind) {
      case 'snapshot': {
        const first = !this.snapshotSeen
        this.snapshotSeen = true
        this.handleEffects(this.state.applySnapshot(line.terminals))
        if (first) this.connected(generation)
        return
      }
      case 'doc':
        if (line.name === null || line.name === APP_DOC) this.scheduleLayout(generation)
        return
      default:
        this.handleEffects(this.state.apply(line))
        // A new folder in the focused pane is a new focus.
        this.later(() => this.sendFocus())
    }
  }

  /** The first snapshot of a connection: from now on it is live. */
  private connected(generation: number): void {
    const ctx = this.ctx
    if (!ctx) return
    this.retryDelay = this.options.retry?.firstMs ?? RETRY_FIRST_MS
    if (this.phase !== 'live') {
      this.phase = 'live'
      this.message = null
      ctx.log.info('Connected to the Herdr app')
      ctx.statusChanged()
    }
    this.sendPanes()
    void this.readFocus(generation, true)
    ctx.clock.clearInterval(this.layoutCheckTimer)
    this.layoutCheckTimer = ctx.clock.setInterval(
      () => this.scheduleLayout(generation, 0),
      this.options.layoutCheckMs ?? LAYOUT_CHECK_MS
    )
    this.updatePolling()
  }

  private failed(error: unknown): void {
    const ctx = this.ctx
    if (!ctx) return
    this.generation++
    this.stream?.stop()
    this.stream = null
    this.clearTimers(ctx)
    const notRunning = error instanceof HerdrAppNotRunning
    const phase: Phase = notRunning ? 'not-running' : 'error'
    const message = notRunning ? null : errorText(error)
    if (phase !== this.phase || message !== this.message) {
      if (notRunning) ctx.log.info("The Herdr app isn't running; trying again later")
      else ctx.log.warn(`Lost the Herdr app: ${message}`)
      this.phase = phase
      this.message = message
      ctx.statusChanged()
    }
    const delay = this.retryDelay
    this.retryDelay = Math.min(delay * 2, this.options.retry?.maxMs ?? RETRY_MAX_MS)
    this.retryTimer = ctx.clock.setTimeout(() => void this.connect(), delay)
  }

  private clearTimers(ctx: CollectorContext): void {
    ctx.clock.clearTimeout(this.retryTimer)
    ctx.clock.clearTimeout(this.layoutTimer)
    ctx.clock.clearInterval(this.layoutCheckTimer)
    this.stopPolling(ctx)
  }

  /** Reads the focus while the app is in front (or while nobody knows what is), and only while live. */
  private updatePolling(): void {
    const ctx = this.ctx
    if (!ctx) return
    const front = this.options.frontmost?.current() ?? null
    const poll = this.phase === 'live' && (front === null || front === HERDR_APP_BUNDLE_ID)
    if (!poll) return this.stopPolling(ctx)
    if (this.pollTimer !== null) return
    const generation = this.generation
    const read = (): void => {
      if (generation === this.generation) void this.readFocus(generation, false)
    }
    this.pollTimer = ctx.clock.setInterval(read, this.options.focusPollMs ?? FOCUS_POLL_MS)
    read()
  }

  private stopPolling(ctx: CollectorContext): void {
    if (this.pollTimer === null) return
    ctx.clock.clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  /** `anyway`: send the focus even if it is the same as last time, as after a (re)connect. */
  private async readFocus(generation: number, anyway: boolean): Promise<void> {
    if (anyway) this.sendFocusAnyway = true
    if (this.readingFocus) return
    this.readingFocus = true
    try {
      const focus = parseFocus(await this.cli.read('status'))
      if (generation !== this.generation) return
      this.state.setFocus(focus)
      // A pane opened since the last `ls`: read it again to know the pane.
      if (this.state.focusIsUnknown()) this.scheduleLayout(generation, 0)
      else this.later(() => this.sendFocus())
    } catch (error) {
      if (generation !== this.generation) return
      this.readFailed('status', error)
    } finally {
      this.readingFocus = false
    }
  }

  private scheduleLayout(
    generation: number,
    ms = this.options.layoutSettleMs ?? LAYOUT_SETTLE_MS
  ): void {
    const ctx = this.ctx
    if (!ctx || generation !== this.generation) return
    ctx.clock.clearTimeout(this.layoutTimer)
    this.layoutTimer = ctx.clock.setTimeout(() => void this.readLayout(generation), ms)
  }

  /** One read at a time; a change during a read makes it read once more after. */
  private async readLayout(generation: number): Promise<void> {
    if (this.readingLayout) {
      this.layoutAgain = true
      return
    }
    this.readingLayout = true
    try {
      const layout = parseLayout(await this.cli.read('ls'))
      if (generation !== this.generation) return
      this.handleEffects(this.state.applyLayout(layout))
      this.later(() => this.sendFocus())
    } catch (error) {
      if (generation !== this.generation) return
      this.readFailed('ls', error)
    } finally {
      this.readingLayout = false
      const again = this.layoutAgain && this.ctx !== null && this.phase === 'live'
      this.layoutAgain = false
      if (again) void this.readLayout(this.generation)
    }
  }

  /** The app quitting ends the connection; any other failure is logged once and tried again later. */
  private readFailed(command: string, error: unknown): void {
    if (error instanceof HerdrAppNotRunning) return this.failed(error)
    const warning = `herdr-app ${command} failed: ${errorText(error)}`
    if (warning === this.lastWarning) return
    this.lastWarning = warning
    this.ctx?.log.warn(warning)
  }

  private handleEffects(effects: Effect[]): void {
    let newPane = false
    let changed = false
    for (const effect of effects) {
      switch (effect.kind) {
        case 'new-pane':
          newPane = true
          break
        case 'pane-changed':
          changed = true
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
    // Before the first snapshot the panes go out once it comes.
    if ((newPane || changed) && this.snapshotSeen) this.sendPanes()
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
      this.ctx?.log.error('Could not handle a Herdr app change', error)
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
