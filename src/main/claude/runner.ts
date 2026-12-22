import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { createInterface } from 'readline'
import { parseStreamLine, type ClaudeEvent, type InitEvent, type ResultEvent } from './events'
import { detectUsageLimit, type UsageLimit } from './usage-limit'

export type PermissionMode =
  'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions'

export type SessionOption = { mode: 'new'; id: string } | { mode: 'resume'; id: string }

export interface ClaudeRunOptions {
  prompt: string
  cwd: string
  /** Path to the `claude` binary. Defaults to `claude` from PATH. */
  binary?: string
  model?: string
  /** Omit to let the CLI pick a new session id (read it from the init event). */
  session?: SessionOption
  permissionMode?: PermissionMode
  allowedTools?: string[]
  addDirs?: string[]
  /** Added to Claude Code's own system prompt. */
  appendSystemPrompt?: string
  /** Settings JSON (object, inlined) or a path to a settings file. */
  settings?: string | object
  /** Limits the built-in tools to these (`--tools`); MCP tools are not affected. */
  tools?: string[]
  /** Don't save the run as a session (`--no-session-persistence`), for small runs nobody resumes. */
  noSessionPersistence?: boolean
  /** Load no MCP servers (`--strict-mcp-config` with no `--mcp-config`), for runs that need none. */
  strictMcpConfig?: boolean
  /** Base environment for the child. Auth variables are always removed. */
  env?: NodeJS.ProcessEnv
  /** How long to wait after SIGTERM before SIGKILL on cancel. */
  killGraceMs?: number
}

export type ClaudeRunStatus = 'success' | 'error' | 'usage-limit' | 'cancelled'

export interface ClaudeRunOutcome {
  status: ClaudeRunStatus
  /** From the init event, else the result, else the session we asked for. */
  sessionId?: string
  result?: ResultEvent
  /** The final result text, if any. */
  text?: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  stderr: string
  usageLimit?: UsageLimit
  /** Why the run counts as failed, when it does. */
  error?: string
}

export interface ClaudeRun {
  readonly args: readonly string[]
  /** All events from the start, in order. Can be iterated more than once. */
  events(): AsyncIterable<ClaudeEvent>
  /** Called for every event from now on. Returns an unsubscribe function. */
  onEvent(listener: (event: ClaudeEvent) => void): () => void
  /** Resolves when the process has exited. Never rejects. */
  done: Promise<ClaudeRunOutcome>
  cancel(): void
}

/**
 * Removed from the child's environment so the CLI uses the claude.ai
 * subscription login; an API key would also hide the claude.ai connectors.
 */
export const STRIPPED_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_AUTH_TOKEN'
] as const

export function newSessionId(): string {
  return randomUUID()
}

export function buildClaudeArgs(options: ClaudeRunOptions): string[] {
  // The CLI would read a prompt that starts with "-" as a flag.
  const prompt = options.prompt.startsWith('-') ? `\n${options.prompt}` : options.prompt
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose']

  if (options.model) args.push('--model', options.model)
  if (options.session?.mode === 'new') args.push('--session-id', options.session.id)
  if (options.session?.mode === 'resume') args.push('--resume', options.session.id)
  if (options.permissionMode) args.push('--permission-mode', options.permissionMode)
  // Both flags are variadic, so each list ends where the next flag starts.
  if (options.allowedTools?.length) args.push('--allowedTools', ...options.allowedTools)
  for (const dir of options.addDirs ?? []) args.push('--add-dir', dir)
  if (options.appendSystemPrompt) args.push('--append-system-prompt', options.appendSystemPrompt)
  if (options.tools) args.push('--tools', options.tools.join(','))
  if (options.noSessionPersistence) args.push('--no-session-persistence')
  if (options.strictMcpConfig) args.push('--strict-mcp-config')
  if (options.settings !== undefined) {
    args.push(
      '--settings',
      typeof options.settings === 'string' ? options.settings : JSON.stringify(options.settings)
    )
  }
  return args
}

export function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const key of STRIPPED_ENV_KEYS) delete env[key]
  return env
}

export function startClaudeRun(options: ClaudeRunOptions): ClaudeRun {
  const args = buildClaudeArgs(options)
  const events: ClaudeEvent[] = []
  const listeners = new Set<(event: ClaudeEvent) => void>()
  const wakers = new Set<() => void>()
  let finished = false
  let cancelled = false
  let stderr = ''
  let spawnError: Error | undefined

  const emit = (event: ClaudeEvent): void => {
    events.push(event)
    for (const listener of listeners) listener(event)
    wake()
  }
  const wake = (): void => {
    for (const waker of wakers) waker()
    wakers.clear()
  }

  const child: ChildProcess = spawn(options.binary ?? 'claude', args, {
    cwd: options.cwd,
    env: childEnv(options.env ?? process.env),
    stdio: ['ignore', 'pipe', 'pipe']
  })

  const stdoutClosed = new Promise<void>((resolve) => {
    if (!child.stdout) return resolve()
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => parseStreamLine(line).forEach(emit))
    lines.on('close', () => resolve())
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => (stderr += chunk))

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('error', (error) => {
      spawnError = error
      resolve({ code: null, signal: null })
    })
    child.on('close', (code, signal) => resolve({ code, signal }))
  })

  let killTimer: NodeJS.Timeout | undefined
  const done = Promise.all([exited, stdoutClosed]).then(([{ code, signal }]) => {
    if (killTimer) clearTimeout(killTimer)
    finished = true
    wake()
    return outcome({
      events,
      code,
      signal,
      stderr,
      cancelled,
      spawnError,
      requestedSession: options.session?.id
    })
  })

  return {
    args,
    events: () => iterate(events, wakers, () => finished),
    onEvent(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    done,
    cancel() {
      if (finished || cancelled) return
      cancelled = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), options.killGraceMs ?? 5000)
    }
  }
}

/** Starts a run and waits for it to finish. */
export function runClaude(options: ClaudeRunOptions): Promise<ClaudeRunOutcome> {
  return startClaudeRun(options).done
}

function iterate(
  events: ClaudeEvent[],
  wakers: Set<() => void>,
  isFinished: () => boolean
): AsyncIterable<ClaudeEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      let index = 0
      while (true) {
        if (index < events.length) {
          yield events[index++]
        } else if (isFinished()) {
          return
        } else {
          await new Promise<void>((resolve) => wakers.add(resolve))
        }
      }
    }
  }
}

function outcome(input: {
  events: ClaudeEvent[]
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  cancelled: boolean
  spawnError?: Error
  requestedSession?: string
}): ClaudeRunOutcome {
  const { events, code, signal, stderr } = input
  const init = events.find((event): event is InitEvent => event.type === 'init')
  const result = events.findLast((event): event is ResultEvent => event.type === 'result')
  const base = {
    sessionId: init?.sessionId ?? result?.sessionId ?? input.requestedSession,
    result,
    text: result?.text,
    exitCode: code,
    signal,
    stderr
  }

  if (input.cancelled) return { ...base, status: 'cancelled' }
  if (input.spawnError) return { ...base, status: 'error', error: input.spawnError.message }

  const usageLimit = detectUsageLimit(events, stderr)
  if (usageLimit) return { ...base, status: 'usage-limit', usageLimit, error: usageLimit.evidence }

  if (!result) {
    return { ...base, status: 'error', error: `claude exited (code ${code}) without a result` }
  }
  if (result.isError || code !== 0) {
    const detail = [result.text, ...result.errors].filter(Boolean).join('\n')
    return { ...base, status: 'error', error: detail || `${result.subtype} (exit ${code})` }
  }
  return { ...base, status: 'success' }
}
