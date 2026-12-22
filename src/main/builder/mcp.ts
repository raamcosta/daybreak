import { execFile } from 'node:child_process'
import { childEnv } from '../claude'
import type { ClaudeEnvironment } from '../pipeline'

export type McpList = { ok: true; servers: McpServer[]; raw: string } | { ok: false; error: string }

export interface McpServer {
  name: string
  /** What `claude mcp list` says after the name, e.g. the command or URL. */
  target: string
  status: string
}

export interface McpListerOptions {
  claude: () => Promise<ClaudeEnvironment>
  timeoutMs: number
  /** How long a good answer is reused. Failures are not cached. */
  cacheMs: number
  now: () => Date
}

/**
 * `claude mcp list` starts every server to check its health, so it is slow.
 * The answer is cached, and a failure only means the catalog says so.
 */
export function mcpLister(options: McpListerOptions): () => Promise<McpList> {
  let cached: { at: number; list: McpList } | undefined
  let running: Promise<McpList> | undefined
  return () => {
    const now = options.now().getTime()
    if (cached && now - cached.at < options.cacheMs) return Promise.resolve(cached.list)
    running ??= listMcpServers(options)
      .then((list) => {
        if (list.ok) cached = { at: options.now().getTime(), list }
        return list
      })
      .finally(() => (running = undefined))
    return running
  }
}

async function listMcpServers(options: McpListerOptions): Promise<McpList> {
  let environment: ClaudeEnvironment
  try {
    environment = await options.claude()
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
  return new Promise((resolve) => {
    execFile(
      environment.binary,
      ['mcp', 'list'],
      { env: childEnv(environment.env), timeout: options.timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = error.killed ? `timed out after ${options.timeoutMs} ms` : stderr.trim()
          resolve({ ok: false, error: detail || error.message })
        } else {
          resolve({ ok: true, servers: parseMcpList(stdout), raw: stdout })
        }
      }
    )
  })
}

/**
 * Reads lines like `github: npx -y @x/github - ✓ Connected`. Other lines are skipped.
 * Plugin servers have colons in their names (`plugin:slack:slack`), so the name ends at the first ": ".
 */
export function parseMcpList(text: string): McpServer[] {
  const servers: McpServer[] = []
  for (const line of text.split('\n')) {
    const match = /^(\S.*?): (.*) - (.+)$/.exec(line.trim())
    if (match) servers.push({ name: match[1], target: match[2].trim(), status: match[3].trim() })
  }
  return servers
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
