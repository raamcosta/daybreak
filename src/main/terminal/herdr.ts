import type { HerdrBackend } from '@shared/settings'
import type { TerminalOpenResult } from '@shared/terminal'

/** Where new herdr tabs go. The same for every backend: it comes from Settings. */
export interface HerdrWorkspaces {
  /** herdr workspace for routines that name none, and for the builder. */
  readonly defaultWorkspace: string
  /** herdr workspace label → the folder its tabs open in. */
  readonly workspaceFolders: Record<string, string>
}

/**
 * Everything the app asks of herdr. `herdrTui` drives the herdr CLI in a
 * terminal; `herdrApp` drives the Herdr desktop app.
 */
export interface Herdr extends HerdrWorkspaces {
  /** True when herdr answers. */
  isRunning(): Promise<boolean>
  /**
   * Opens the named tab in the given workspace (both created if missing),
   * starts `claude` there and brings it to the front.
   */
  openInTerminal(options: OpenInTerminalOptions): Promise<TerminalOpenResult>
  /** Always a new tab (and the workspace, if missing), with the command running in it, then focused. */
  openNewTab(options: NewTabOptions): Promise<HerdrPane>
  /** A new pane running `claude` (or resuming a session), with an optional draft in its input, then focused. */
  openClaudePane(options: ClaudePaneOptions): Promise<HerdrPane & { sessionId: string | null }>
  /** Whether the pane still exists. Any failure, herdr not running included, counts as gone. */
  paneExists(paneId: string): Promise<boolean>
  /** Shows the tab and brings herdr to the front. */
  focusTab(target: Pick<HerdrPane, 'workspaceId' | 'tabId'>): Promise<void>
}

export class HerdrError extends Error {}

export interface HerdrPane {
  workspaceId: string
  tabId: string
  paneId: string
}

export interface OpenInTerminalOptions {
  workspaceLabel: string
  /** A tab with this name is reused: Claude starts in a new pane next to what runs there. */
  tabName: string
  /** Where claude runs. `claude --resume` only finds a session from the folder it ran in. */
  cwd: string
  /** The workspace's own folder, if it has one: new tabs open there and Claude may use it. */
  folder?: string
  sessionId?: string
  firstMessage: string
}

export interface NewTabOptions {
  workspaceLabel: string
  tabName: string
  cwd: string
  /** Typed into the new tab's pane as it is, so it must already be shell-quoted. */
  command: string
}

export interface ClaudePaneOptions {
  /** null: a new workspace named `workspaceLabel`. */
  workspaceId: string | null
  workspaceLabel?: string
  /** Opens beside this tab's panes; null: a new tab named `tabName`. */
  tabId: string | null
  tabName: string
  /** The name to give the new pane, if any. */
  paneName?: string | null
  cwd: string
  /** Typed into Claude's input and left there for me to send. Unset: nothing is typed. */
  draft?: string
  /** The Claude Code session to resume instead of starting a new one. */
  resume?: string
}

const TAB_NAME_LIMIT = 40

/** Cut to fit herdr's tab bar. */
export function shortTabName(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > TAB_NAME_LIMIT ? `${trimmed.slice(0, TAB_NAME_LIMIT - 1)}…` : trimmed
}

/**
 * Sends each call to the backend picked at that moment, so a change in
 * Settings applies without a restart.
 */
export function pickedHerdr(
  backends: Record<HerdrBackend, Herdr>,
  picked: () => HerdrBackend
): Herdr {
  const herdr = (): Herdr => backends[picked()]
  return {
    get defaultWorkspace() {
      return herdr().defaultWorkspace
    },
    get workspaceFolders() {
      return herdr().workspaceFolders
    },
    isRunning: () => herdr().isRunning(),
    openInTerminal: (options) => herdr().openInTerminal(options),
    openNewTab: (options) => herdr().openNewTab(options),
    openClaudePane: (options) => herdr().openClaudePane(options),
    paneExists: (paneId) => herdr().paneExists(paneId),
    focusTab: (target) => herdr().focusTab(target)
  }
}
