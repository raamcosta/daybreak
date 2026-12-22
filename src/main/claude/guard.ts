import { join } from 'path'
import type { ClaudeRunOptions } from './runner'

export const GUARD_SCRIPT_NAME = 'claude-guard.mjs'

/**
 * Tools every guarded run may use, on top of the routine's own list. ToolSearch
 * only loads tool schemas, but without it deferred MCP tools (Atlassian,
 * Slack…) can't be called at all.
 */
export const BASE_READ_TOOLS = [
  'Read',
  'Grep',
  'Glob',
  'WebSearch',
  'WebFetch',
  'ToolSearch'
] as const

/**
 * Guard rule for one read-only shell command (ls, find, grep, git log, gh pr
 * view…). The installed CLI sometimes has no Grep or Glob tool, and then Bash
 * is the only way to search files.
 */
export const READ_ONLY_SHELL_RULE = 'Bash(read-only)'

/**
 * `--allowedTools` can't express the read-only rule, so the CLI allows all
 * Bash and the hook denies every command that isn't read-only.
 */
const READ_ONLY_SHELL_TOOL = 'Bash'

export interface GuardLocation {
  /** Node, or the Electron binary (run as Node through ELECTRON_RUN_AS_NODE). */
  nodePath: string
  scriptPath: string
}

/**
 * Where the guard script is. Packaged: copied next to app.asar by
 * electron-builder `extraResources`. Dev: `resources/` in the repo.
 */
export function guardScriptPath(app: {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
}): string {
  return app.isPackaged
    ? join(app.resourcesPath, GUARD_SCRIPT_NAME)
    : join(app.appPath, 'resources', GUARD_SCRIPT_NAME)
}

export interface GuardOptions {
  /** Give matched tools an explicit "allow", for tools --allowedTools can't list ahead of time. */
  approve?: boolean
}

/** The settings JSON for `--settings` that installs the guard as a PreToolUse hook. */
export function guardSettings(
  guard: GuardLocation,
  allowedTools: readonly string[],
  options: GuardOptions = {}
): object {
  const command = [
    'ELECTRON_RUN_AS_NODE=1',
    shellQuote(guard.nodePath),
    shellQuote(guard.scriptPath),
    shellQuote(JSON.stringify(allowedTools)),
    ...(options.approve ? [shellQuote(JSON.stringify({ approve: true }))] : [])
  ].join(' ')
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: '*',
          // `onFailure: block` makes a hook that can't start deny the call
          // instead of letting it through (Claude Code v2.1.295+).
          hooks: [{ type: 'command', command, timeout: 30, onFailure: 'block' }]
        }
      ]
    }
  }
}

type GuardedOptions = Required<
  Pick<ClaudeRunOptions, 'settings' | 'permissionMode' | 'allowedTools'>
>

/**
 * Source runs and the report summary: they only read and print their answer.
 * The hook is the hard limit; `--allowedTools` is still needed so read-only
 * MCP tools aren't denied for lack of a prompt.
 */
export function readOnlyRunOptions(guard: GuardLocation, readTools: string[]): GuardedOptions {
  return guardedOptions(guard, unique([...BASE_READ_TOOLS, ...readTools]))
}

const FILE_WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit']

/**
 * Agent steps that can't write: read tools, the read-only shell, MCP read
 * tools, the given tools (the sources' and the step's own), and Write/Edit
 * only for files in the step's own folder, where it puts its output. The hook
 * approves matches itself, because MCP read tools are only known by pattern.
 */
export function readOnlyStepOptions(
  guard: GuardLocation,
  readTools: string[],
  stepDir: string
): GuardedOptions {
  const rules = [
    ...BASE_READ_TOOLS,
    READ_ONLY_SHELL_RULE,
    ...MCP_READ_PATTERNS,
    ...readTools,
    ...FILE_WRITE_TOOLS.map((tool) => `${tool}(${stepDir})`)
  ]
  return {
    settings: guardSettings(guard, unique(rules), { approve: true }),
    permissionMode: 'dontAsk',
    allowedTools: unique([
      ...BASE_READ_TOOLS,
      READ_ONLY_SHELL_TOOL,
      ...readTools,
      ...FILE_WRITE_TOOLS
    ])
  }
}

/** MCP tools whose names say they only read. */
export const MCP_READ_PATTERNS = [
  'get',
  'list',
  'search',
  'read',
  'fetch',
  'find',
  'query',
  'lookup',
  'view',
  'describe'
]
  .flatMap((verb) => [`mcp__*__${verb}*`, `mcp__*_${verb}_*`])
  // Atlassian's v2 server runs most reads through one generic tool and finds them with
  // `discover`. Its writes go through `executeWrite` and `executeDestructive`, which stay blocked.
  .concat(['mcp__*__executeRead', 'mcp__*__discover'])

/** Folders under the routines root that the builder may write to. */
export const BUILDER_WRITE_FOLDERS = ['sources', 'routines'] as const

/**
 * Builder chats: read tools, read-only shell, MCP read tools, Write/Edit only for files
 * under `sources/` and `routines/` of the routines root, and `rm` only for files in the
 * folder of the routine or source the chat builds. The hook approves matches itself,
 * because MCP read tools are only known by pattern.
 */
export function builderRunOptions(
  guard: GuardLocation,
  routinesRoot: string,
  targetFolder: string
): GuardedOptions {
  const folders = BUILDER_WRITE_FOLDERS.map((folder) => join(routinesRoot, folder))
  const fileRules = ['Write', 'Edit', 'MultiEdit'].flatMap((tool) =>
    folders.map((folder) => `${tool}(${folder})`)
  )
  const rules = [
    ...BASE_READ_TOOLS,
    READ_ONLY_SHELL_RULE,
    ...MCP_READ_PATTERNS,
    ...fileRules,
    `Remove(${targetFolder})`
  ]
  return {
    settings: guardSettings(guard, rules, { approve: true }),
    permissionMode: 'dontAsk',
    allowedTools: [...BASE_READ_TOOLS, READ_ONLY_SHELL_TOOL, 'Write', 'Edit', 'MultiEdit']
  }
}

function guardedOptions(guard: GuardLocation, tools: string[]): GuardedOptions {
  return {
    settings: guardSettings(guard, unique([...tools, READ_ONLY_SHELL_RULE])),
    permissionMode: 'dontAsk',
    allowedTools: unique([...tools, READ_ONLY_SHELL_TOOL])
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
