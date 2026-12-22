import type { RunRef } from './pipeline'

/** What "Open in terminal" can open. */
export type TerminalOpenRequest =
  | { kind: 'step'; ref: RunRef; stepId: string }
  | { kind: 'builder'; cwd: string; sessionId?: string }

/** Where the terminal ended up: a herdr tab, or a plain Ghostty window when herdr isn't running. */
export type TerminalOpenResult =
  { via: 'herdr'; workspaceId: string; tabId: string; paneId: string } | { via: 'ghostty' }
