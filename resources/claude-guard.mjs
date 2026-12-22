// PreToolUse hook for Claude Code runs started by Daybreak.
//
// Usage: node claude-guard.mjs '<JSON array of allowed tool rules>' ['<JSON options>']
// Reads the hook input JSON on stdin. Allowed tools get no output, so the
// normal permission flow (--allowedTools, permission mode) still applies.
// Everything else gets a "deny" decision. The CLI's --allowedTools can't
// express Bash(read-only), so callers pass plain Bash there and this hook is
// the real check.
//
// Options:
//   {"approve":true}       allowed tools get an "allow" decision instead of no
//                          output, for tools --allowedTools can't name ahead of
//                          time (MCP read tools matched by a pattern)
//
// Rules:
//   Read                   exact tool name
//   mcp__*__get*           * matches any run of characters in the tool name
//   Bash(git log *)        Bash only, * is a wildcard over the command; commands
//                          with shell control characters never match
//   Bash(read-only)        Bash only, for one simple command from a fixed list of
//                          programs that only read (ls, find, grep, git log,
//                          gh pr view…), with the flags that write or run other
//                          programs blocked. Runs need it to search files when
//                          the CLI leaves out its Grep and Glob tools.
//   Write(/abs/folder)     Write, Edit, MultiEdit or NotebookEdit, only for a file
//                          inside that folder (after resolving .. and symlinks)
//   Remove(/abs/folder)    Bash only, for `rm <file>…` with no flags or globs,
//                          where each file is a plain file inside that folder
//
// Any internal error exits 2, which Claude Code treats as a block.

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

const SHELL_CONTROL = /[;&|`$<>\n\r(){}]/
const FILE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
const READ_ONLY_SHELL = 'Bash(read-only)'
const REMOVE_RULE = /^Remove\((.*)\)$/s
const READ_ONLY_PROGRAMS =
  'ls, pwd, find, grep, rg, cat, head, tail, wc, date, which, file, stat, tree, and read-only git and gh'

function wildcard(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 's')
}

// A new file can still sit under a symlinked folder, so resolve the deepest
// part that exists and keep the rest as written.
function realPath(path) {
  if (existsSync(path)) return realpathSync(path)
  const parent = dirname(path)
  return parent === path ? path : join(realPath(parent), basename(path))
}

function insideFolder(folder, filePath, cwd) {
  if (typeof filePath !== 'string' || filePath === '' || !isAbsolute(folder)) return false
  const root = realPath(resolve(folder))
  const base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : process.cwd()
  const target = realPath(resolve(base, filePath))
  return target.startsWith(root.endsWith(sep) ? root : root + sep)
}

// Only words we can read exactly as the shell will: plain words and simple
// '…' or "…" quotes. Anything that could change how the shell splits or
// expands the command gives null, which denies it.
function splitWords(command) {
  const words = []
  let word = null
  let i = 0
  while (i < command.length) {
    const char = command[i]
    if (char === ' ' || char === '\t') {
      if (word !== null) words.push(word)
      word = null
      i++
      continue
    }
    const atStart = word === null
    word ??= ''
    if (char === "'" || char === '"') {
      const end = command.indexOf(char, i + 1)
      if (end === -1) return null
      const quoted = command.slice(i + 1, end)
      if (char === '"' && quoted.includes('\\')) return null
      word += quoted
      i = end + 1
      continue
    }
    if (char === '\\') return null
    // A glob at the start of a word could expand to a file named like a flag
    // (-delete), and # starts a comment.
    if (atStart && /[*?[#]/.test(char)) return null
    word += char
    i++
  }
  if (word !== null) words.push(word)
  return words
}

function findFlag(args, flags) {
  return args.find((arg) => flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)))
}

// Short flags can be bundled (-vd), so every letter of a -xyz word counts.
function findShortFlag(args, letters) {
  return args.find(
    (arg) => /^-[^-]/.test(arg) && [...arg.slice(1)].some((letter) => letters.includes(letter))
  )
}

function blocked(program, flag) {
  return flag ? `${program} ${flag} is not allowed` : null
}

const FIND_ACTIONS = [
  '-exec',
  '-execdir',
  '-delete',
  '-ok',
  '-okdir',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls'
]

const PROGRAMS = {
  ls: () => null,
  pwd: () => null,
  cat: () => null,
  head: () => null,
  tail: () => null,
  wc: () => null,
  which: () => null,
  stat: () => null,
  grep: () => null,
  find: (args) =>
    blocked(
      'find',
      args.find((arg) => FIND_ACTIONS.includes(arg))
    ),
  rg: (args) => blocked('rg', findFlag(args, ['--pre', '--pre-glob'])),
  tree: (args) =>
    blocked(
      'tree',
      args.find((arg) => arg.startsWith('-o') || arg.startsWith('--output'))
    ),
  file: (args) => blocked('file', findFlag(args, ['--compile']) ?? findShortFlag(args, ['C'])),
  date: (args) => blocked('date', findFlag(args, ['--set']) ?? findShortFlag(args, ['s'])),
  git: checkGit,
  gh: checkGh
}

const GIT_COMMANDS = [
  'log',
  'status',
  'diff',
  'show',
  'branch',
  'remote',
  'rev-parse',
  'ls-files',
  'blame',
  'describe',
  'tag'
]

// With none of these, `git branch <name>` and `git tag <name>` create one.
const GIT_LIST_FLAGS = [
  '-l',
  '--list',
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at'
]

function checkGit(args) {
  let rest = args
  while (rest[0] === '-C' || rest[0] === '--no-pager') {
    if (rest[0] === '-C' && rest.length < 2) return 'git -C needs a folder'
    rest = rest.slice(rest[0] === '-C' ? 2 : 1)
  }
  const [command, ...options] = rest
  if (!GIT_COMMANDS.includes(command)) {
    return command ? `git ${command} is not on the read-only list` : 'git needs a command'
  }
  // These write files, or run programs named in the git config.
  const unsafe = findFlag(options, ['--output', '--ext-diff', '--textconv'])
  if (unsafe) return `git ${unsafe} is not allowed`
  const hasName = options.some((arg) => !arg.startsWith('-'))
  if (command === 'branch') {
    const write =
      findFlag(options, [
        '--delete',
        '--move',
        '--copy',
        '--force',
        '--set-upstream-to',
        '--unset-upstream',
        '--edit-description'
      ]) ?? findShortFlag(options, ['d', 'D', 'm', 'M', 'c', 'C', 'u', 'f'])
    if (write) return `git branch ${write} is not allowed`
    const lists =
      findFlag(options, [...GIT_LIST_FLAGS, '--verbose']) ?? findShortFlag(options, ['v'])
    if (hasName && !lists) return 'git branch may only list branches (add --list)'
  }
  if (command === 'tag') {
    const write =
      findFlag(options, [
        '--delete',
        '--annotate',
        '--sign',
        '--local-user',
        '--message',
        '--file',
        '--force',
        '--edit'
      ]) ?? findShortFlag(options, ['d', 'a', 's', 'u', 'm', 'F', 'f', 'e'])
    if (write) return `git tag ${write} is not allowed`
    const lists = findFlag(options, GIT_LIST_FLAGS) ?? findShortFlag(options, ['n'])
    if (hasName && !lists) return 'git tag may only list tags (add --list)'
  }
  if (command === 'remote') {
    const action = options.find((arg) => !arg.startsWith('-'))
    const ok =
      action === undefined
        ? options.every((arg) => arg === '-v' || arg === '--verbose')
        : ['show', 'get-url'].includes(action)
    if (!ok) return 'git remote may only use -v, show or get-url'
  }
  return null
}

const GH_GROUPS = ['pr', 'issue', 'run', 'repo', 'release', 'workflow']
const GH_VERBS = ['list', 'view', 'status', 'checks', 'diff']

function checkGh(args) {
  const [group, verb, ...options] = args
  if (group === 'api') return checkGhApi(args.slice(1))
  const web = findFlag(args, ['--web']) ?? findShortFlag(args, ['w'])
  if (web) return `gh ${web} is not allowed`
  if (group === 'search') return null
  if (group === 'auth' && verb === 'status') {
    return blocked(
      'gh auth status',
      findFlag(options, ['--show-token']) ?? findShortFlag(options, ['t'])
    )
  }
  if (GH_GROUPS.includes(group) && GH_VERBS.includes(verb)) return null
  return `gh ${[group, verb].filter(Boolean).join(' ')} is not on the read-only list`
}

// gh api sends a GET unless it gets fields, a body or another method.
function checkGhApi(args) {
  const body = findFlag(args, ['--field', '--raw-field', '--input'])
  if (body) return `gh api ${body} is not allowed`
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    let method
    if (arg === '-X' || arg === '--method') method = args[++i] ?? ''
    else if (arg.startsWith('--method=')) method = arg.slice('--method='.length)
    else if (arg.startsWith('-X')) method = arg.slice(2)
    // Bundled short flags could hide -f or -X, so only known single ones pass.
    else if (/^-[^-]/.test(arg) && !['-H', '-i', '-q', '-t', '-p'].includes(arg)) {
      return `gh api ${arg} is not allowed`
    }
    if (method !== undefined && method.toUpperCase() !== 'GET') {
      return 'gh api may only send GET requests'
    }
  }
  return null
}

/** Why the command is not an allowed read-only command, or null when it is. */
function readOnlyProblem(command) {
  if (command === '') return 'the command is empty'
  if (SHELL_CONTROL.test(command)) {
    return 'only one simple command is allowed, without ; & | $ ` < > ( ) { } or new lines'
  }
  const words = splitWords(command)
  if (words === null || words.length === 0) return 'the command could not be read safely'
  const [program, ...args] = words
  if (!Object.hasOwn(PROGRAMS, program)) return `${program} is not on the read-only list`
  return PROGRAMS[program](args)
}

/** Why the command is not an allowed `rm` of files in the folder, or null when it is. */
function removeProblem(command, folder, cwd) {
  if (SHELL_CONTROL.test(command)) return 'rm must be one simple command'
  const words = splitWords(command)
  if (words === null || words[0] !== 'rm') return 'only rm can remove files'
  const paths = words.slice(1)
  if (paths.length === 0) return 'rm needs at least one file'
  for (const path of paths) {
    // A flag could make rm recursive, and a glob could match more than the agent named.
    if (path.startsWith('-')) return `rm ${path} is not allowed: name each file, with no flags`
    if (/[*?[]/.test(path)) return `rm ${path} is not allowed: name each file, with no globs`
    const base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : process.cwd()
    const target = resolve(base, path)
    if (!existsSync(target) || !lstatSync(target).isFile()) {
      return `${path} is not a file (folders and links can't be removed)`
    }
    if (!insideFolder(folder, target, cwd)) return `${path} is outside ${folder}`
  }
  return null
}

function bashCommand(toolInput) {
  return typeof toolInput?.command === 'string' ? toolInput.command.trim() : ''
}

function matches(rule, toolName, toolInput, cwd) {
  if (rule === READ_ONLY_SHELL) {
    return toolName === 'Bash' && readOnlyProblem(bashCommand(toolInput)) === null
  }
  const remove = REMOVE_RULE.exec(rule)
  if (remove) {
    return toolName === 'Bash' && removeProblem(bashCommand(toolInput), remove[1], cwd) === null
  }
  const scoped = /^([A-Za-z0-9_-]+)\((.*)\)$/s.exec(rule)
  if (scoped) {
    const [, name, pattern] = scoped
    if (name !== toolName) return false
    if (name === 'Bash') {
      const command = bashCommand(toolInput)
      return command !== '' && !SHELL_CONTROL.test(command) && wildcard(pattern).test(command)
    }
    if (FILE_TOOLS.includes(name)) {
      return insideFolder(pattern, toolInput?.file_path ?? toolInput?.notebook_path, cwd)
    }
    return false
  }
  if (rule.includes('*')) return wildcard(rule).test(toolName)
  return rule === toolName
}

function decide(permissionDecision, permissionDecisionReason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision,
        ...(permissionDecisionReason ? { permissionDecisionReason } : {})
      }
    })
  )
}

try {
  const allowed = JSON.parse(process.argv[2] ?? 'null')
  if (!Array.isArray(allowed) || !allowed.every((rule) => typeof rule === 'string')) {
    throw new Error('expected a JSON array of tool rules as the first argument')
  }
  const options = JSON.parse(process.argv[3] ?? '{}') ?? {}
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const toolName = input.tool_name
  if (typeof toolName !== 'string') throw new Error('hook input has no tool_name')

  if (!allowed.some((rule) => matches(rule, toolName, input.tool_input, input.cwd))) {
    const command = bashCommand(input.tool_input)
    const removeFolder = allowed.map((rule) => REMOVE_RULE.exec(rule)?.[1]).find(Boolean)
    const shellProblem =
      toolName !== 'Bash'
        ? null
        : removeFolder && /^rm(\s|$)/.test(command)
          ? removeProblem(command, removeFolder, input.cwd)
          : allowed.includes(READ_ONLY_SHELL)
            ? readOnlyProblem(command)
            : null
    decide(
      'deny',
      shellProblem
        ? `Daybreak blocked this Bash command: ${shellProblem}. Run one read-only command at a time (${READ_ONLY_PROGRAMS}).`
        : `Daybreak blocked ${toolName}: this run may only use ${allowed.join(', ') || 'no tools'}.`
    )
  } else if (options.approve === true) {
    decide('allow')
  }
  process.exit(0)
} catch (error) {
  process.stderr.write(`Daybreak guard failed, blocking the tool call: ${error.message}\n`)
  process.exit(2)
}
