import { homedir } from 'node:os'
import { join } from 'node:path'
import type { IpcEvent, IpcEventPayload } from '@shared/ipc'
import { registerAppIpc, type AppInfo, type ShellLike } from './app/ipc'
import {
  consoleLogger,
  createBoard,
  herdrBackendLink,
  type BoardHost,
  type HerdrBackendLink,
  type T3ProjectsLink
} from './board'
import { runCommand } from './control/commands'
import { startControlServer } from './control/server'
import { sessionKeeper } from './board/resume'
import type { PollHostLink } from './board/collectors/poller'
import {
  BuilderService,
  DefinitionsWatcher,
  builderPaths,
  loadSystemPrompt,
  mcpLister,
  registerBuilderIpc,
  writeCatalog
} from './builder'
import { guardScriptPath } from './claude'
import { type IpcMainLike } from './ipc'
import type { AppPaths } from './appFiles'
import { Power, type PowerEvents } from './power'
import type { FailedRun, WaitingRun } from './notifications/notifier'
import {
  InteractiveWatcher,
  Pipeline,
  locateClaude,
  once,
  registerPipelineIpc,
  type ClaudeEnvironment
} from './pipeline'
import { RoutinesRepo, registerRoutinesIpc } from './routines'
import { moveDataToCoveredDays } from './routines/dataMove'
import { Scheduler, SchedulerStore, registerSchedulerIpc, schedulerStatePath } from './scheduler'
import { SettingsStore, registerSettingsIpc, settingsPath } from './settings'
import {
  defaultHerdrAppDeps,
  defaultTerminalDeps,
  herdrApp,
  herdrTui,
  defaultT3Deps,
  pickedHerdr,
  registerTerminalIpc,
  t3Backend,
  withT3,
  type HerdrWorkspaces,
  type TerminalDeps
} from './terminal'

const MINUTE_MS = 60 * 1000

/** The parts of the app that differ between Electron and the browser-mode server. */
export interface HostDeps {
  ipc: IpcMainLike
  /** Pushes an event to the page (the window, or every connected browser tab). */
  emit<E extends IpcEvent>(event: E, payload: IpcEventPayload<E>): void
  app: AppInfo
  shell: ShellLike
  /** Tells me when a run waits for me or a step fails. */
  notifier: { runWaiting(run: WaitingRun): void; runFailed(run: FailedRun): void }
  /** Number of runs that wait for me, for the Dock badge and the menu bar. */
  setOpenCount(count: number): void
  setOpenAtLogin(enabled: boolean): void
  power: PowerEvents
  paths: AppPaths
  /** Runs the guard hook script, so Node or the Electron binary. */
  nodePath: string
  /** Unset: `~/routines` if it exists, else in Daybreak's app data folder. */
  routinesRoot?: string
  /** Unset: the real `claude`, found through the login shell. */
  claude?: () => Promise<ClaudeEnvironment>
  /** Unset: herdr and the terminal from Settings. */
  terminal?: (fromSettings: TerminalDeps) => TerminalDeps
  /** Set from Settings here; the Board's herdr input follows it. Unset: only the commands follow Settings. */
  herdrBackend?: HerdrBackendLink
  /**
   * T3 Code next to herdr: the project folders are set from Settings here, and
   * the Board's T3 input follows them. Unset: no T3 Code.
   */
  t3?: { projects: T3ProjectsLink; sessionsDir: string }
  /** Unset: `~/.claude/skills`. */
  skillsRoot?: string
  /** The Board's data folder, power events and inputs. */
  board: BoardHost
  /** Unset: the Board's polled inputs don't run Claude or `gh` with the login shell's PATH. */
  boardPolls?: PollHostLink
  /** Where the `daybreak` command line reaches the app. Unset: no command line. */
  controlSocket?: string
}

export interface WiredApp {
  routinesRoot: string
  /** Resolves when the routines folder is set up and the scheduler runs. */
  ready: Promise<void>
  /** Stops everything at once. Resolves when the Board's last day file is written. */
  dispose(): Promise<void>
}

/** Builds every service and registers every IPC handler. Synchronous, so all handlers exist before the page can call one. */
export function wireApp(host: HostDeps): WiredApp {
  let disposed = false
  registerAppIpc(host.ipc, host.app, host.shell)

  const routines = new RoutinesRepo({ root: host.routinesRoot })
  registerRoutinesIpc(host.ipc, routines)

  // Defaults until load() resolves; the pieces below read it on each use or get it applied.
  const settings = new SettingsStore(settingsPath(routines.root))
  registerSettingsIpc(host.ipc, settings)

  const guard = { nodePath: host.nodePath, scriptPath: guardScriptPath(host.paths) }
  const claude =
    host.claude ??
    once(() =>
      locateClaude({
        override: process.env.DAYBREAK_CLAUDE_PATH,
        shell: process.env.SHELL || '/bin/zsh',
        baseEnv: process.env,
        timeoutMs: 15_000
      })
    )
  const workspaces: HerdrWorkspaces = {
    get defaultWorkspace() {
      return settings.get().herdrWorkspace
    },
    get workspaceFolders() {
      return Object.fromEntries(
        Object.entries(settings.get().workspaceFolders).map(([workspace, folder]) => [
          workspace,
          folder.replace(/^~(?=\/|$)/, homedir())
        ])
      )
    }
  }
  const baseTerminal = defaultTerminalDeps()
  const fromSettings: TerminalDeps = {
    ...baseTerminal,
    get terminalApp() {
      return settings.get().terminalApp
    },
    get defaultWorkspace() {
      return workspaces.defaultWorkspace
    },
    get workspaceFolders() {
      return workspaces.workspaceFolders
    }
  }
  // The herdr backend is picked here only: the commands and the Board's herdr input both follow it.
  const herdrBackend = host.herdrBackend ?? herdrBackendLink()
  const tuiDeps = host.terminal ? host.terminal(fromSettings) : fromSettings
  const herdr = pickedHerdr(
    {
      tui: herdrTui(tuiDeps),
      app: herdrApp({
        ...defaultHerdrAppDeps(),
        // The same runner as the TUI, so a host that fakes commands fakes these too.
        run: tuiDeps.run,
        get terminalApp() {
          return settings.get().terminalApp
        },
        get defaultWorkspace() {
          return workspaces.defaultWorkspace
        },
        get workspaceFolders() {
          return workspaces.workspaceFolders
        }
      })
    },
    () => herdrBackend.current()
  )
  const t3Projects = host.t3?.projects
  const terminal = host.t3
    ? withT3(
        herdr,
        t3Backend({
          ...defaultT3Deps(host.t3.sessionsDir),
          // The same runner as herdr's, so a host that fakes commands fakes these too.
          run: tuiDeps.run,
          projects: () => t3Projects?.current() ?? []
        })
      )
    : herdr
  const power = new Power(
    host.power,
    () => Date.now(),
    { setTimeout, clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
    (message) => console.log(message)
  )
  const pipeline = new Pipeline({
    repo: routines,
    guard,
    claude,
    maxConcurrent: settings.get().maxConcurrentRuns,
    defaultModels: () => ({
      source: settings.get().sourceModel,
      plan: settings.get().planModel
    }),
    defaultBackoffMs: 30 * MINUTE_MS,
    runTimeoutMs: 30 * MINUTE_MS,
    scriptTimeoutMs: 10 * MINUTE_MS,
    awake: power,
    now: () => new Date(),
    terminal
  })
  registerPipelineIpc(host.ipc, pipeline)
  host.boardPolls?.connect({
    environment: claude,
    guard,
    usageLimitUntil: () => {
      const until = pipeline.status().pausedUntil
      return until ? Date.parse(until) : null
    }
  })
  const interactive = new InteractiveWatcher({
    steps: pipeline,
    terminal,
    timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
    intervalMs: 30 * 1000
  })
  registerTerminalIpc(host.ipc, {
    terminal,
    routinesRoot: routines.root,
    stepTarget: (ref, stepId) => pipeline.terminalTarget(ref, stepId)
  })

  const builderFiles = builderPaths(host.paths)
  const mcpServers = mcpLister({
    claude,
    timeoutMs: 45_000,
    cacheMs: 10 * MINUTE_MS,
    now: () => new Date()
  })
  const definitionsWatcher = new DefinitionsWatcher({
    root: routines.root,
    onChange: () => host.emit('builder:definitionsChanged', {}),
    debounceMs: 300
  })
  const builder = new BuilderService({
    repo: routines,
    guard,
    claude,
    rebuildCatalog: () =>
      writeCatalog({
        repo: routines,
        mcpServers,
        skillsRoot: host.skillsRoot ?? join(homedir(), '.claude', 'skills')
      }),
    systemPrompt: () => loadSystemPrompt(builderFiles, routines.root),
    emit: (sessionId, event) => host.emit('builder:event', { sessionId, event }),
    definitionsChanged: () => definitionsWatcher.poke(),
    retroRuns: (routineId, scope) => pipeline.retroRuns(routineId, scope),
    model: 'opus',
    turnTimeoutMs: 30 * MINUTE_MS
  })
  registerBuilderIpc(host.ipc, builder)

  host.setOpenCount(0)

  // Apart from the routines: it has its own store, and a failure only shows on its screen.
  const board = createBoard({
    openHerdrTab: (tab) => terminal.focusTab(tab),
    openClaudePane: (options) => terminal.openClaudePane(options),
    sessionKept: sessionKeeper(join(homedir(), '.claude', 'projects')),
    ...host.board,
    // Browser mode has no windows: the page opens the events view in a tab, and every tab gets updates.
    inspector: host.board.inspector ?? {
      open: () => false,
      active: () => true,
      push: (update) => host.emit('board:inspector', update)
    },
    ipc: host.ipc,
    push: (snapshot) => host.emit('board:snapshot', snapshot)
  })
  void board.start()
  const control = host.controlSocket
    ? startControlServer(
        host.controlSocket,
        (args) => runCommand(args, board.actions),
        consoleLogger('control')
      )
    : null

  const store = new SchedulerStore(schedulerStatePath(routines.root))
  const scheduler = new Scheduler({
    repo: routines,
    runner: {
      startScheduledRun: (routineId, forDate) =>
        pipeline.startRun({ routineId, forDate, trigger: 'schedule' })
    },
    store,
    now: () => new Date(),
    timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
    power,
    retryAfterMinutes: 30
  })
  registerSchedulerIpc(host.ipc, scheduler)

  const applySettings = (changed: Set<string>): void => {
    const current = settings.get()
    if (changed.has('maxConcurrentRuns')) pipeline.setMaxConcurrent(current.maxConcurrentRuns)
    if (changed.has('openAtLogin')) host.setOpenAtLogin(current.openAtLogin)
    if (changed.has('herdrBackend')) herdrBackend.use(current.herdrBackend)
    if (changed.has('t3Projects')) {
      t3Projects?.use(current.t3Projects.map((folder) => folder.replace(/^~(?=\/|$)/, homedir())))
    }
  }
  settings.onChange((_, changed) => applySettings(new Set(changed)))

  const refreshOpenCount = async (): Promise<void> => {
    host.setOpenCount(await pipeline.waitingCount())
  }
  const logCountError = (error: unknown): void =>
    console.error('Could not count the runs that wait for me', error)

  pipeline.onRunsChanged((refs) => {
    host.emit('pipeline:changed', { refs })
    refreshOpenCount().catch(logCountError)
  })
  pipeline.onQueueChanged((status) => host.emit('runs:changed', status))
  pipeline.onWaiting((step) => host.notifier.runWaiting(step))
  pipeline.onFailed((step) => host.notifier.runFailed(step))

  const ready = routines
    .ensure()
    // A failed move must not stop the scheduler: runs then collect those days again.
    .then(() =>
      moveOldData(routines).catch((error: unknown) =>
        console.error('Could not move the old source data', error)
      )
    )
    .then(() => settings.load())
    .then(() =>
      applySettings(new Set(['maxConcurrentRuns', 'openAtLogin', 'herdrBackend', 't3Projects']))
    )
    .then(() => routines.cleanupData())
    .then(() => pipeline.recoverRuns())
    .then(() => {
      if (!disposed) definitionsWatcher.start()
    })
    .then(() => {
      if (!disposed) return interactive.start()
      return undefined
    })
    .then(() => refreshOpenCount())
    .then(() => store.load())
    .then(() => {
      if (!disposed) scheduler.start()
    })
    .catch((error: unknown) => {
      console.error('Could not set up the routines folder', error)
      // The herdr input waits for a pick; a setup that failed early must not leave it waiting.
      herdrBackend.use(settings.get().herdrBackend)
    })

  return {
    routinesRoot: routines.root,
    ready,
    dispose() {
      disposed = true
      control?.close()
      const boardStopped = board.stop()
      scheduler.stop()
      interactive.stop()
      definitionsWatcher.stop()
      builder.dispose()
      pipeline.dispose()
      return boardStopped
    }
  }
}

/** Once: data saved under the run's day moves to the day it covers. */
async function moveOldData(routines: RoutinesRepo): Promise<void> {
  const sources = await routines.listSources()
  const nowSources = new Set(
    sources.entries.filter((s) => s.definition.reuse === 'never').map((s) => s.id)
  )
  const { moved, trashed } = await moveDataToCoveredDays({
    root: routines.root,
    nowSources,
    trashDir: join(homedir(), '.Trash')
  })
  if (moved + trashed > 0) {
    console.log(`Moved ${moved} data files to the day they cover; ${trashed} went to the Trash`)
  }
}
