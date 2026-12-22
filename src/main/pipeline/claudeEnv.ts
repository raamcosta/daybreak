import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { delimiter, join } from 'node:path'

/** How to start `claude` and its tools (MCP servers, scripts) from the app. */
export interface ClaudeEnvironment {
  binary: string
  env: NodeJS.ProcessEnv
}

export interface LocateClaudeOptions {
  /** A full path to `claude` that wins over the login shell's answer. */
  override?: string
  /** The login shell, usually `$SHELL`. */
  shell: string
  baseEnv: NodeJS.ProcessEnv
  timeoutMs: number
}

const PATH_MARK = '__DAYBREAK_PATH__='
const CLAUDE_MARK = '__DAYBREAK_CLAUDE__='

// Markers, because a login shell may print a banner or other noise around our output.
const PROBE = `printf '${PATH_MARK}%s\\n' "$PATH"; printf '${CLAUDE_MARK}%s\\n' "$(command -v claude)"`

/**
 * An app opened from Finder gets a minimal PATH, so neither `claude` nor the
 * tools its MCP servers start (node, npx, uvx…) would be found. Asks the login
 * shell once for its PATH and for where `claude` is.
 */
export async function locateClaude(options: LocateClaudeOptions): Promise<ClaudeEnvironment> {
  const output = await probeShell(options.shell, options.timeoutMs)
  const lines = output.split('\n')
  const marked = (mark: string): string | undefined =>
    lines
      .find((line) => line.startsWith(mark))
      ?.slice(mark.length)
      .trim() || undefined

  const path = marked(PATH_MARK) ?? options.baseEnv.PATH
  const binary = options.override || marked(CLAUDE_MARK) || (await findOnPath(path))
  // A missing answer must not be kept: while Claude Code updates itself, `claude` is
  // briefly gone, and every run after that would fail until the app restarts.
  if (!binary)
    throw new Error(`Could not find claude with ${options.shell} or on PATH (${path ?? ''})`)
  return { binary, env: { ...options.baseEnv, PATH: path } }
}

async function findOnPath(path: string | undefined): Promise<string | undefined> {
  for (const folder of (path ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(folder, 'claude')
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Not in this folder.
    }
  }
  return undefined
}

function probeShell(shell: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile(shell, ['-lc', PROBE], { timeout: timeoutMs }, (_error, stdout) => {
      resolve(typeof stdout === 'string' ? stdout : '')
    })
  })
}

/** Runs `load` the first time it is needed and reuses the answer. A failure is retried next time. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined
  return () => {
    cached ??= load().catch((error: unknown) => {
      cached = undefined
      throw error
    })
    return cached
  }
}
