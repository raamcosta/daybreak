import { z } from 'zod'
import type { TerminalOpenResult } from '@shared/terminal'
import { execFileRunner, type CommandResult, type CommandRunner } from './commandRunner'
import {
  HerdrError,
  shortTabName,
  type ClaudePaneOptions,
  type Herdr,
  type HerdrWorkspaces,
  type HerdrPane,
  type NewTabOptions,
  type OpenInTerminalOptions
} from './herdr'
import { SESSION_ID, claudeCommand, shellQuote } from './shell'
import { programPath } from './programPath'

/** What the herdr CLI backend needs. */
export interface TerminalDeps extends HerdrWorkspaces {
  run: CommandRunner
  /** Full path, because an app opened from the Dock doesn't get the login shell's PATH. */
  herdrPath: string
  /** Login shell for the Ghostty fallback window. */
  shell: string
  /** The macOS app to bring to the front, e.g. "Ghostty". */
  terminalApp: string
}

/** herdr in a terminal, through its CLI. Reads `deps` on each call, so changes to them apply at once. */
export function herdrTui(deps: TerminalDeps): Herdr {
  return {
    get defaultWorkspace() {
      return deps.defaultWorkspace
    },
    get workspaceFolders() {
      return deps.workspaceFolders
    },
    isRunning: () => herdrIsRunning(deps),
    openInTerminal: (options) => openInTerminal(options, deps),
    openNewTab: (options) => openNewTab(options, deps),
    openClaudePane: (options) => openClaudePane(options, deps),
    paneExists: (paneId) => paneExists(paneId, deps),
    focusTab: (target) => focusTab(target, deps)
  }
}

export function defaultTerminalDeps(): TerminalDeps {
  return {
    run: execFileRunner,
    herdrPath: programPath('herdr'),
    shell: process.env.SHELL || '/bin/zsh',
    terminalApp: 'Ghostty',
    defaultWorkspace: 'routines',
    workspaceFolders: {}
  }
}

const WorkspaceList = z.object({
  result: z.object({
    workspaces: z.array(z.object({ workspace_id: z.string(), label: z.string() }))
  })
})

const WorkspaceCreated = z.object({
  result: z.object({
    workspace: z.object({ workspace_id: z.string() }),
    tab: z.object({ tab_id: z.string() }),
    root_pane: z.object({ pane_id: z.string() })
  })
})

const TabList = z.object({
  result: z.object({ tabs: z.array(z.object({ tab_id: z.string(), label: z.string() })) })
})

const PaneList = z.object({
  result: z.object({
    panes: z.array(z.object({ pane_id: z.string(), tab_id: z.string(), focused: z.boolean() }))
  })
})

const PaneCreated = z.object({
  result: z.object({ pane: z.object({ pane_id: z.string() }) })
})

const TabCreated = z.object({
  result: z.object({
    tab: z.object({ tab_id: z.string() }),
    root_pane: z.object({ pane_id: z.string() })
  })
})

/**
 * Opens the named herdr tab in the given workspace (both created if missing),
 * starts `claude` there and brings Ghostty to the front. Falls back to a new
 * Ghostty window when herdr isn't running.
 */
export async function openInTerminal(
  options: OpenInTerminalOptions,
  deps: TerminalDeps
): Promise<TerminalOpenResult> {
  const elsewhere = options.folder !== undefined && options.folder !== options.cwd
  const tabCwd = options.folder ?? options.cwd
  // The pane opens in the workspace folder, but a resumed session must run where it started.
  const command = elsewhere
    ? `cd ${shellQuote(options.cwd)} && ${claudeCommand(options.firstMessage, options.sessionId, options.folder)}`
    : claudeCommand(options.firstMessage, options.sessionId)
  const herdr = (...args: string[]): Promise<CommandResult> => deps.run(deps.herdrPath, args)

  const list = await herdr('workspace', 'list')
  const workspaces = list.exitCode === 0 ? parseJson(WorkspaceList, list.stdout) : undefined
  if (!workspaces) {
    await openGhostty(options.cwd, command, deps)
    return { via: 'ghostty' }
  }

  const existing = workspaces.result.workspaces.find((w) => w.label === options.workspaceLabel)
  const tab = existing && (await findTab(herdr, existing.workspace_id, options.tabName))
  let target: HerdrPane
  if (existing && tab) {
    const panes = expectJson(
      PaneList,
      await herdr('pane', 'list', '--workspace', existing.workspace_id)
    ).result.panes.filter((p) => p.tab_id === tab)
    const beside = panes.find((p) => p.focused) ?? panes[0]
    if (!beside) throw new HerdrError(`herdr tab ${tab} has no panes`)
    const created = expectJson(
      PaneCreated,
      await herdr(
        'pane',
        'split',
        beside.pane_id,
        '--direction',
        'right',
        '--cwd',
        tabCwd,
        '--no-focus'
      )
    )
    target = { workspaceId: existing.workspace_id, tabId: tab, paneId: created.result.pane.pane_id }
  } else {
    target = await createTab(herdr, existing?.workspace_id, options.workspaceLabel, {
      label: options.tabName,
      cwd: tabCwd
    })
  }

  expectOk(await herdr('pane', 'run', target.paneId, command))
  await focusTab(target, deps)
  return { via: 'herdr', ...target }
}

/** True when the herdr server answers. */
export async function herdrIsRunning(deps: TerminalDeps): Promise<boolean> {
  return (await deps.run(deps.herdrPath, ['workspace', 'list'])).exitCode === 0
}

/**
 * Always a new tab (and the workspace, if missing), with the command running
 * in it, then focused. No plain-terminal fallback: the caller needs the pane
 * to follow it, so it fails when herdr isn't running.
 */
export async function openNewTab(options: NewTabOptions, deps: TerminalDeps): Promise<HerdrPane> {
  const herdr = (...args: string[]): Promise<CommandResult> => deps.run(deps.herdrPath, args)
  const workspaces = expectJson(WorkspaceList, await herdr('workspace', 'list'))
  const existing = workspaces.result.workspaces.find((w) => w.label === options.workspaceLabel)
  const target = await createTab(herdr, existing?.workspace_id, options.workspaceLabel, {
    label: options.tabName,
    cwd: options.cwd
  })
  expectOk(await herdr('pane', 'run', target.paneId, options.command))
  await focusTab(target, deps)
  return target
}

/** Whether the pane still exists. Any failure, herdr not running included, counts as gone. */
export async function paneExists(paneId: string, deps: TerminalDeps): Promise<boolean> {
  return (await deps.run(deps.herdrPath, ['pane', 'get', paneId])).exitCode === 0
}

/** Shows the tab and brings the terminal app to the front. */
export async function focusTab(
  target: Pick<HerdrPane, 'workspaceId' | 'tabId'>,
  deps: TerminalDeps
): Promise<void> {
  expectOk(await deps.run(deps.herdrPath, ['workspace', 'focus', target.workspaceId]))
  expectOk(await deps.run(deps.herdrPath, ['tab', 'focus', target.tabId]))
  await deps.run('open', ['-a', deps.terminalApp])
}

async function createTab(
  herdr: (...args: string[]) => Promise<CommandResult>,
  workspaceId: string | undefined,
  workspaceLabel: string,
  tab: { label: string; cwd: string }
): Promise<HerdrPane> {
  if (workspaceId) {
    const created = expectJson(
      TabCreated,
      await herdr(
        'tab',
        'create',
        '--workspace',
        workspaceId,
        '--cwd',
        tab.cwd,
        '--label',
        tab.label,
        '--no-focus'
      )
    )
    return {
      workspaceId,
      tabId: created.result.tab.tab_id,
      paneId: created.result.root_pane.pane_id
    }
  }
  // A new workspace already comes with one tab, so we use it instead of adding a second.
  const created = expectJson(
    WorkspaceCreated,
    await herdr('workspace', 'create', '--label', workspaceLabel, '--cwd', tab.cwd, '--no-focus')
  )
  const target = {
    workspaceId: created.result.workspace.workspace_id,
    tabId: created.result.tab.tab_id,
    paneId: created.result.root_pane.pane_id
  }
  expectOk(await herdr('tab', 'rename', target.tabId, tab.label))
  return target
}

async function findTab(
  herdr: (...args: string[]) => Promise<CommandResult>,
  workspaceId: string,
  label: string
): Promise<string | undefined> {
  const tabs = expectJson(TabList, await herdr('tab', 'list', '--workspace', workspaceId))
  return tabs.result.tabs.find((t) => t.label === label)?.tab_id
}

/** A new terminal window running `command`, for when herdr isn't running. */
export async function openGhostty(
  cwd: string,
  command: string,
  deps: Pick<TerminalDeps, 'run' | 'shell' | 'terminalApp'>
): Promise<void> {
  // Keep a shell open after claude exits, so the window doesn't vanish with the conversation.
  const script = `${command}; exec ${shellQuote(deps.shell)} -l`
  const result = await deps.run('open', [
    '-na',
    deps.terminalApp,
    '--args',
    `--working-directory=${cwd}`,
    '-e',
    deps.shell,
    '-lc',
    script
  ])
  if (result.exitCode !== 0) {
    throw new Error(`Could not open ${deps.terminalApp}: ${result.stderr.trim()}`)
  }
}

function parseJson<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

function expectOk(result: CommandResult): CommandResult {
  if (result.exitCode !== 0) {
    throw new HerdrError(`herdr failed: ${(result.stderr || result.stdout).trim()}`)
  }
  return result
}

function expectJson<T>(schema: z.ZodType<T>, result: CommandResult): T {
  const parsed = parseJson(schema, expectOk(result).stdout)
  if (!parsed) throw new HerdrError(`Unexpected herdr output: ${result.stdout.trim()}`)
  return parsed
}

const AgentStarted = z.object({
  result: z.object({
    agent: z.object({
      agent_session: z.object({ value: z.string() }).nullable().optional()
    })
  })
})

/** How long Claude may take to be ready for input in the new pane. */
const CLAUDE_START_MS = 60_000
/** herdr waits up to CLAUDE_START_MS itself; this leaves it time to answer. */
const CLAUDE_START_RUN_MS = CLAUDE_START_MS + 10_000
/**
 * A new pane's shell takes a moment to start, and until then herdr refuses
 * to start an agent in it ("agent_pane_busy").
 */
const SHELL_READY_MS = 15_000
const SHELL_RETRY_MS = 250

/** How often to look for Claude's input while it starts. */
const INPUT_POLL_MS = 100

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Claude's welcome banner and its input prompt are on screen. */
function claudeInputShows(screen: string): boolean {
  return screen.includes('Claude Code') && screen.includes('❯')
}

/**
 * The draft's start is on screen (Claude shows it in its input). Only its
 * start: Claude wraps long lines, and typing it twice is worse than once.
 */
function draftShows(screen: string, draft: string): boolean {
  const start = draft.trim().split('\n')[0].slice(0, 24)
  return start === '' || screen.includes(start)
}

function paneBusy(result: CommandResult): boolean {
  return `${result.stdout}${result.stderr}`.includes('agent_pane_busy')
}

/**
 * A new pane running `claude` (or resuming a session) with `draft` in its
 * input, not sent, then focused. Returns the pane and Claude's session id
 * when herdr knows it.
 */
export async function openClaudePane(
  options: ClaudePaneOptions,
  deps: TerminalDeps
): Promise<HerdrPane & { sessionId: string | null }> {
  const herdr = (...args: string[]): Promise<CommandResult> => deps.run(deps.herdrPath, args)
  let target: HerdrPane
  if (options.resume !== undefined && !SESSION_ID.test(options.resume)) {
    throw new Error(`Invalid Claude session id: ${options.resume}`)
  }
  if (options.workspaceId && options.tabId) {
    const panes = expectJson(
      PaneList,
      await herdr('pane', 'list', '--workspace', options.workspaceId)
    ).result.panes.filter((p) => p.tab_id === options.tabId)
    const beside = panes.find((p) => p.focused) ?? panes.at(-1)
    if (!beside) throw new HerdrError(`herdr tab ${options.tabId} has no panes`)
    const created = expectJson(
      PaneCreated,
      await herdr(
        'pane',
        'split',
        beside.pane_id,
        '--direction',
        'right',
        '--cwd',
        options.cwd,
        '--no-focus'
      )
    )
    target = {
      workspaceId: options.workspaceId,
      tabId: options.tabId,
      paneId: created.result.pane.pane_id
    }
  } else {
    target = await createTab(
      herdr,
      options.workspaceId ?? undefined,
      options.workspaceLabel ?? '',
      {
        label: shortTabName(options.tabName),
        cwd: options.cwd
      }
    )
  }
  if (options.paneName) await herdr('pane', 'rename', target.paneId, options.paneName)
  // Show it now: Claude takes a few seconds to start, and the tab is the sign that it is coming.
  await focusTab(target, deps)
  // herdr wants a name unique among live agents.
  const name = `card-${Math.random().toString(36).slice(2, 8)}`
  const start = (): Promise<CommandResult> =>
    deps.run(
      deps.herdrPath,
      [
        'agent',
        'start',
        name,
        '--kind',
        'claude',
        '--pane',
        target.paneId,
        '--timeout',
        String(CLAUDE_START_MS),
        ...(options.resume ? ['--', '--resume', options.resume] : [])
      ],
      { timeoutMs: CLAUDE_START_RUN_MS }
    )
  const startUntilShellReady = async (): Promise<CommandResult> => {
    const giveUpAt = Date.now() + SHELL_READY_MS
    let result = await start()
    while (paneBusy(result) && Date.now() < giveUpAt) {
      await sleep(SHELL_RETRY_MS)
      result = await start()
    }
    return result
  }
  const { draft } = options
  if (draft === undefined) {
    const started = expectJson(AgentStarted, await startUntilShellReady())
    await herdr('agent', 'focus', name)
    return { ...target, sessionId: started.result.agent.agent_session?.value ?? null }
  }
  let ready = false
  const starting = startUntilShellReady().finally(() => (ready = true))
  // herdr says Claude is ready seconds after its input shows, so type as soon as it shows.
  let typedEarly = false
  while (!ready) {
    const screen = await herdr('pane', 'read', target.paneId, '--source', 'visible')
    if (!ready && claudeInputShows(screen.stdout)) {
      // If this fails, it is typed again once herdr says Claude is ready.
      typedEarly = (await herdr('pane', 'send-text', target.paneId, draft)).exitCode === 0
      break
    }
    await sleep(INPUT_POLL_MS)
  }
  const started = expectJson(AgentStarted, await starting)
  // Text typed while Claude was still starting can be lost; then it goes in again.
  const shown = typedEarly
    ? draftShows((await herdr('pane', 'read', target.paneId, '--source', 'visible')).stdout, draft)
    : false
  if (!shown) expectOk(await herdr('pane', 'send-text', target.paneId, draft))
  await herdr('agent', 'focus', name)
  return { ...target, sessionId: started.result.agent.agent_session?.value ?? null }
}
