/**
 * Terminal programs (herdr, the Herdr app) tell a process which pane it runs
 * in with these variables. Daybreak never runs in a pane, but it inherits them
 * when it is started from one (`open -a Daybreak`, `npm run dev`). Every
 * Claude run it starts would then be taken for that pane's agent, and the
 * pane's session would change with each run. Where herdr's socket is
 * (`HERDR_SOCKET_PATH`, `HC_SOCKET`, `HC_SESSION`) is not about a pane, so it stays.
 */
const PANE_ENV_KEYS = [
  'HC_TERMINAL_ID',
  'HC_TERMINAL_SOCKET',
  'HC_SCOPE',
  'HERDR_PANE_ID',
  'HERDR_ENV'
] as const

/** Removes the launching terminal's pane from `env`, in place. */
export function forgetLaunchTerminal(env: NodeJS.ProcessEnv): void {
  for (const key of PANE_ENV_KEYS) delete env[key]
}
