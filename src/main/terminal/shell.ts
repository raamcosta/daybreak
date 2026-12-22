/** Quotes one argument for a POSIX shell (bash, zsh). */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** What a Claude session id may hold, so one is safe on a command line. */
export const SESSION_ID = /^[A-Za-z0-9_-]+$/

/**
 * The `claude` command line to type into a terminal, safe to hand to a shell.
 * `addDir` gives Claude a second folder, e.g. the project the routine is about.
 */
export function claudeCommand(firstMessage: string, sessionId?: string, addDir?: string): string {
  const message = typedMessage(firstMessage)
  const extra = addDir ? `--add-dir ${shellQuote(addDir)} ` : ''
  if (sessionId === undefined) return `claude ${extra}${shellQuote(message)}`
  if (!SESSION_ID.test(sessionId)) throw new Error(`Invalid Claude session id: ${sessionId}`)
  return `claude --resume ${sessionId} ${extra}${shellQuote(message)}`
}

/**
 * `write`: the step can do anything, so nothing asks (`--permission-mode auto`).
 * `read-only`: the guard hook and the read tool list, like a headless read-only step.
 */
export type InteractivePermissions =
  { kind: 'write' } | { kind: 'read-only'; settings: string | object; allowedTools: string[] }

export interface InteractiveClaudeOptions {
  sessionId: string
  model: string
  chrome: boolean
  permissions: InteractivePermissions
  /** The step folder: the session may run in a project folder, but reads its prompt and writes its output here. */
  addDir: string
  firstMessage: string
}

/** A new interactive `claude` session with a fixed id, for an interactive agent step. */
export function interactiveClaudeCommand(options: InteractiveClaudeOptions): string {
  if (!SESSION_ID.test(options.sessionId)) {
    throw new Error(`Invalid Claude session id: ${options.sessionId}`)
  }
  const parts = [
    'claude',
    '--session-id',
    options.sessionId,
    '--model',
    shellQuote(options.model),
    '--add-dir',
    shellQuote(options.addDir)
  ]
  if (options.chrome) parts.push('--chrome')
  const { permissions } = options
  if (permissions.kind === 'write') parts.push('--permission-mode', 'auto')
  else {
    const { settings } = permissions
    parts.push(
      '--settings',
      shellQuote(typeof settings === 'string' ? settings : JSON.stringify(settings))
    )
  }
  parts.push(shellQuote(typedMessage(options.firstMessage)))
  // Last, because `--allowedTools` takes every argument after it, and would eat the message.
  if (permissions.kind === 'read-only' && permissions.allowedTools.length > 0) {
    parts.push('--allowedTools', ...permissions.allowedTools.map(shellQuote))
  }
  return parts.join(' ')
}

function typedMessage(text: string): string {
  // The command is typed into a live terminal, so a control character (e.g. Ctrl-C)
  // or a newline would act as a key press instead of being part of the message.
  // eslint-disable-next-line no-control-regex
  const message = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  // claude would read a leading dash as one of its own flags.
  return message.startsWith('-') ? ` ${message}` : message
}
