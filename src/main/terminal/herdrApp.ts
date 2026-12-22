import { z } from 'zod'
import type { TerminalOpenResult } from '@shared/terminal'
import { execFileRunner, type CommandResult, type CommandRunner } from './commandRunner'
import {
  HerdrError,
  shortTabName,
  type ClaudePaneOptions,
  type Herdr,
  type HerdrPane,
  type HerdrWorkspaces,
  type NewTabOptions,
  type OpenInTerminalOptions
} from './herdr'
import { openGhostty } from './herdrTui'
import { SESSION_ID, claudeCommand, shellQuote } from './shell'
import { programPath } from './programPath'

/** What the Herdr desktop app backend needs. */
export interface HerdrAppDeps extends HerdrWorkspaces {
  run: CommandRunner
  /** Full paths, because an app opened from the Dock doesn't get the login shell's PATH. */
  herdrAppPath: string
  hcPath: string
  /** The macOS app to bring to the front. */
  appName: string
  /** Login shell that runs each new pane's command. */
  shell: string
  /** The terminal app for the plain window used when Herdr isn't running. */
  terminalApp: string
  /** How long to wait for Claude to report its session id. Default: 60 s. */
  sessionWaitMs?: number
  /** How often to look for it. Default: 250 ms. */
  sessionPollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** The Herdr desktop app, through `herdr-app` and `hc`. Reads `deps` on each call, so changes to them apply at once. */
export function herdrApp(deps: HerdrAppDeps): Herdr {
  return {
    get defaultWorkspace() {
      return deps.defaultWorkspace
    },
    get workspaceFolders() {
      return deps.workspaceFolders
    },
    isRunning: async () => (await deps.run(deps.herdrAppPath, ['status'])).exitCode === 0,
    openInTerminal: (options) => openInTerminal(options, deps),
    openNewTab: (options) => openNewTab(options, deps),
    openClaudePane: (options) => openClaudePane(options, deps),
    paneExists: (paneId) => paneExists(paneId, deps),
    focusTab: (target) => focusTab(target, deps)
  }
}

export function defaultHerdrAppDeps(): HerdrAppDeps {
  return {
    run: execFileRunner,
    herdrAppPath: programPath('herdr-app'),
    hcPath: programPath('hc'),
    appName: 'Herdr',
    shell: process.env.SHELL || '/bin/zsh',
    terminalApp: 'Ghostty',
    defaultWorkspace: 'routines',
    workspaceFolders: {}
  }
}

const Tab = z.object({
  id: z.string(),
  name: z.string().nullable(),
  terminals: z.array(z.object({ terminal: z.string(), pane: z.string() }))
})
type Tab = z.infer<typeof Tab>

const Layout = z.object({
  spaces: z.array(z.object({ id: z.string(), name: z.string().nullable(), tabs: z.array(Tab) }))
})
type Layout = z.infer<typeof Layout>

const Status = z.object({ focused_pane: z.string().nullable().optional() })

const Created = z.object({
  space: z.string().optional(),
  tab: z.string().optional(),
  pane: z.string().optional(),
  terminal: z.string()
})

const Split = z.object({ pane: z.string(), terminal: z.string() })

const Failure = z.object({ error: z.unknown() })

const TerminalInfo = z.object({
  labels: z.record(z.string(), z.string()).nullable().optional(),
  status: z.object({ app: z.string().nullable().optional() }).nullable().optional()
})

/** Runs one `herdr-app do` command. Its arguments go as one JSON object, so no name is ever read as a flag. */
function doCommand(
  deps: HerdrAppDeps,
  command: string,
  args: Record<string, unknown>
): Promise<CommandResult> {
  return deps.run(deps.herdrAppPath, ['do', command, JSON.stringify(args)])
}

/** A `herdr-app do` command whose reply we need. */
async function act<T>(
  deps: HerdrAppDeps,
  command: string,
  args: Record<string, unknown>,
  schema: z.ZodType<T>
): Promise<T> {
  const result = expectOk(await doCommand(deps, command, args))
  const parsed = parseJson(schema, result.stdout)
  if (!parsed) throw new HerdrError(`Unexpected herdr-app output: ${result.stdout.trim()}`)
  return parsed
}

async function layout(deps: HerdrAppDeps): Promise<Layout> {
  const result = expectOk(await deps.run(deps.herdrAppPath, ['ls']))
  const parsed = parseJson(Layout, result.stdout)
  if (!parsed) throw new HerdrError(`Unexpected herdr-app output: ${result.stdout.trim()}`)
  return parsed
}

/**
 * Opens the named tab in the given space (both created if missing), starts
 * `claude` there and brings Herdr to the front. Falls back to a new terminal
 * window when Herdr isn't running.
 */
async function openInTerminal(
  options: OpenInTerminalOptions,
  deps: HerdrAppDeps
): Promise<TerminalOpenResult> {
  const elsewhere = options.folder !== undefined && options.folder !== options.cwd
  const claude = claudeCommand(
    options.firstMessage,
    options.sessionId,
    elsewhere ? options.folder : undefined
  )

  const list = await deps.run(deps.herdrAppPath, ['ls'])
  const current = list.exitCode === 0 ? parseJson(Layout, list.stdout) : undefined
  if (!current) {
    const command = elsewhere ? `cd ${shellQuote(options.cwd)} && ${claude}` : claude
    await openGhostty(options.cwd, command, deps)
    return { via: 'ghostty' }
  }

  // A resumed session must run where it started, whatever folder the pane opens in.
  const argv = [deps.shell, '-lc', `cd ${shellQuote(options.cwd)} && exec ${claude}`]
  const space = current.spaces.find((s) => s.name === options.workspaceLabel)
  const tab = space?.tabs.find((t) => t.name === options.tabName)
  let target: HerdrPane
  if (space && tab) {
    const beside = await paneBeside(tab, 'first', deps)
    const split = await act(deps, 'pane.split', { direction: 'right', pane: beside, argv }, Split)
    target = { workspaceId: space.id, tabId: tab.id, paneId: split.pane }
  } else {
    target = await newTab(deps, space?.id, options.workspaceLabel, {
      name: options.tabName,
      folder: options.folder ?? options.cwd,
      argv
    })
  }
  await focusTab(target, deps)
  return {
    via: 'herdr',
    workspaceId: target.workspaceId,
    tabId: target.tabId,
    paneId: target.paneId
  }
}

/**
 * Always a new tab (and the space, if missing), with the command running in
 * it, then focused. No plain-terminal fallback: the caller needs the pane to
 * follow it, so it fails when Herdr isn't running.
 */
async function openNewTab(options: NewTabOptions, deps: HerdrAppDeps): Promise<HerdrPane> {
  const space = (await layout(deps)).spaces.find((s) => s.name === options.workspaceLabel)
  const target = await newTab(deps, space?.id, options.workspaceLabel, {
    name: options.tabName,
    folder: options.cwd,
    argv: [deps.shell, '-lc', options.command]
  })
  // The caller follows this pane by its id, so tools that put idle Claude panes to sleep
  // must leave it be. Only a request: the tab works without it.
  await deps.run(deps.hcPath, ['label', target.terminal, `${PARK_LABEL}=never`])
  await focusTab(target, deps)
  return { workspaceId: target.workspaceId, tabId: target.tabId, paneId: target.paneId }
}

/**
 * A new pane running `claude` (or resuming a session), focused at once.
 * The draft goes in as Claude's first message. Returns the pane and Claude's
 * session id, or null when Claude doesn't report one in time.
 */
async function openClaudePane(
  options: ClaudePaneOptions,
  deps: HerdrAppDeps
): Promise<HerdrPane & { sessionId: string | null }> {
  if (options.resume !== undefined && !SESSION_ID.test(options.resume)) {
    throw new Error(`Invalid Claude session id: ${options.resume}`)
  }
  const argv = [deps.shell, '-lc', `cd ${shellQuote(options.cwd)} && exec ${claudeLine(options)}`]
  let target: HerdrPane & { terminal: string }
  if (options.workspaceId && options.tabId) {
    const tab = (await layout(deps)).spaces
      .flatMap((s) => s.tabs)
      .find((t) => t.id === options.tabId)
    if (!tab) throw new HerdrError(`Herdr has no tab ${options.tabId}`)
    const beside = await paneBeside(tab, 'last', deps)
    const split = await act(deps, 'pane.split', { direction: 'right', pane: beside, argv }, Split)
    target = {
      workspaceId: options.workspaceId,
      tabId: options.tabId,
      paneId: split.pane,
      terminal: split.terminal
    }
  } else {
    target = await newTab(deps, options.workspaceId ?? undefined, options.workspaceLabel ?? '', {
      name: shortTabName(options.tabName),
      folder: options.cwd,
      argv
    })
  }
  // Only a nicety: the pane works without its name.
  if (options.paneName) {
    await doCommand(deps, 'pane.rename', { pane: target.paneId, name: options.paneName })
  }
  // Show it now: Claude takes a few seconds to start, and the pane is the sign that it is coming.
  await focusTab(target, deps)
  const sessionId = await claudeSession(target.terminal, deps)
  return {
    workspaceId: target.workspaceId,
    tabId: target.tabId,
    paneId: target.paneId,
    sessionId
  }
}

/** Whether the pane still exists. Any failure, Herdr not running included, counts as gone. */
async function paneExists(paneId: string, deps: HerdrAppDeps): Promise<boolean> {
  try {
    return (await layout(deps)).spaces.some((s) =>
      s.tabs.some((t) => t.terminals.some((terminal) => terminal.pane === paneId))
    )
  } catch {
    return false
  }
}

/** Shows the tab and brings Herdr to the front. */
async function focusTab(
  target: Pick<HerdrPane, 'workspaceId' | 'tabId'>,
  deps: HerdrAppDeps
): Promise<void> {
  expectOk(await doCommand(deps, 'space.select', { id: target.workspaceId }))
  expectOk(await doCommand(deps, 'tab.select', { id: target.tabId }))
  await deps.run('open', ['-a', deps.appName])
}

/** `claude`, resuming a session and with a first message when asked. */
function claudeLine(options: ClaudePaneOptions): string {
  const resume = options.resume ? ` --resume ${options.resume}` : ''
  const draft = options.draft?.trim()
  if (!draft) return `claude${resume}`
  // claude would read a leading dash as one of its own flags.
  const message = draft.startsWith('-') ? ` ${draft}` : draft
  return `claude${resume} ${shellQuote(message)}`
}

/** The focused pane when it is in this tab, else the tab's first or last one. */
async function paneBeside(
  tab: Tab,
  otherwise: 'first' | 'last',
  deps: HerdrAppDeps
): Promise<string> {
  const panes = tab.terminals.map((t) => t.pane)
  const status = await deps.run(deps.herdrAppPath, ['status'])
  const focused = status.exitCode === 0 ? parseJson(Status, status.stdout)?.focused_pane : null
  const beside =
    focused && panes.includes(focused) ? focused : otherwise === 'first' ? panes[0] : panes.at(-1)
  if (!beside) throw new HerdrError(`Herdr tab ${tab.id} has no panes`)
  return beside
}

/** A new tab in the space, or a new space whose first tab it is. Neither takes the focus yet. */
async function newTab(
  deps: HerdrAppDeps,
  spaceId: string | undefined,
  spaceName: string,
  tab: { name: string; folder: string; argv: string[] }
): Promise<HerdrPane & { terminal: string }> {
  const created = spaceId
    ? await act(
        deps,
        'tab.new',
        { space: spaceId, name: tab.name, folder: tab.folder, argv: tab.argv, focus: false },
        Created
      )
    : await act(
        deps,
        'space.new',
        { name: spaceName, folder: tab.folder, tab: tab.name, argv: tab.argv, focus: false },
        Created
      )
  const workspaceId = created.space ?? spaceId
  if (!workspaceId || !created.tab) {
    throw new HerdrError(`herdr-app did not say where it opened terminal ${created.terminal}`)
  }
  const paneId = created.pane ?? (await paneOf(created.terminal, deps))
  return { workspaceId, tabId: created.tab, paneId, terminal: created.terminal }
}

/** The pane that shows a terminal, from the window's layout. */
async function paneOf(terminal: string, deps: HerdrAppDeps): Promise<string> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  // A terminal just made may take a moment to show in the layout.
  for (let attempt = 0; ; attempt++) {
    const pane = (await layout(deps)).spaces
      .flatMap((s) => s.tabs)
      .flatMap((t) => t.terminals)
      .find((t) => t.terminal === terminal)?.pane
    if (pane) return pane
    if (attempt >= PANE_LOOKUPS - 1) break
    await sleep(PANE_LOOKUP_MS)
  }
  throw new HerdrError(`Herdr shows terminal ${terminal} in no pane`)
}

const PANE_LOOKUPS = 10
const PANE_LOOKUP_MS = 200

/** Whether a sleeping-pane tool may park the Claude in a terminal. */
const PARK_LABEL = 'claude.park'

const SESSION_WAIT_MS = 60_000
const SESSION_POLL_MS = 250

/**
 * Claude's session id, once Claude in the terminal reports it. The label
 * stays after Claude exits, so it only counts while Claude runs there.
 */
async function claudeSession(terminal: string, deps: HerdrAppDeps): Promise<string | null> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const giveUpAt = now() + (deps.sessionWaitMs ?? SESSION_WAIT_MS)
  for (;;) {
    const result = await deps.run(deps.hcPath, ['get', terminal, '--json'])
    const info = result.exitCode === 0 ? parseJson(TerminalInfo, result.stdout) : undefined
    const session =
      info?.status?.app === 'claude-code' ? info.labels?.['claude.session'] : undefined
    if (session && SESSION_ID.test(session)) return session
    if (now() >= giveUpAt) return null
    await sleep(deps.sessionPollMs ?? SESSION_POLL_MS)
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
  if (result.exitCode === 0) return result
  const failure = parseJson(Failure, result.stdout)
  const message =
    failure === undefined
      ? (result.stderr || result.stdout).trim()
      : typeof failure.error === 'string'
        ? failure.error
        : JSON.stringify(failure.error)
  throw new HerdrError(`herdr-app failed: ${message}`)
}
