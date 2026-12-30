// "Open in terminal" and interactive steps through herdr.
export {
  HerdrError,
  pickedHerdr,
  shortTabName,
  type ClaudePaneOptions,
  type Herdr,
  type HerdrPane,
  type HerdrWorkspaces,
  type NewTabOptions,
  type OpenInTerminalOptions
} from './herdr'
export { defaultTerminalDeps, herdrTui, type TerminalDeps } from './herdrTui'
export { defaultHerdrAppDeps, herdrApp, type HerdrAppDeps } from './herdrApp'
export {
  interactiveClaudeCommand,
  shellQuote,
  type InteractiveClaudeOptions,
  type InteractivePermissions
} from './shell'
export { execFileRunner, type CommandRunner, type CommandResult } from './commandRunner'
export { registerTerminalIpc, type TerminalIpcDeps } from './ipc'
export { t3Backend, withT3, type T3Backend, type T3BackendDeps } from './t3'
export { defaultT3Deps } from './t3Cli'
