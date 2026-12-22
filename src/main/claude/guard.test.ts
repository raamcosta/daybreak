import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  builderRunOptions,
  guardScriptPath,
  guardSettings,
  readOnlyRunOptions,
  readOnlyStepOptions,
  type GuardLocation
} from './guard'

const guard: GuardLocation = {
  nodePath: process.execPath,
  scriptPath: guardScriptPath({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
}

function hookInput(toolName: string, toolInput: object = {}): string {
  return JSON.stringify({
    session_id: 'abc123',
    transcript_path: '/tmp/t.jsonl',
    cwd: '/tmp',
    permission_mode: 'dontAsk',
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: 'toolu_01'
  })
}

interface HookRun {
  status: number | null
  decision?: string
  reason?: string
  stderr: string
}

function runHookCommand(command: string, input: string): HookRun {
  const result = spawnSync('/bin/sh', ['-c', command], { input, encoding: 'utf8' })
  const output = result.stdout.trim() ? JSON.parse(result.stdout) : undefined
  return {
    status: result.status,
    decision: output?.hookSpecificOutput?.permissionDecision,
    reason: output?.hookSpecificOutput?.permissionDecisionReason,
    stderr: result.stderr
  }
}

function hookCommand(options: { settings: string | object }): string {
  const settings = options.settings as {
    hooks: { PreToolUse: { hooks: { command: string }[] }[] }
  }
  return settings.hooks.PreToolUse[0].hooks[0].command
}

function runGuard(allowed: string[], input: string): HookRun {
  return runHookCommand(hookCommand({ settings: guardSettings(guard, allowed) }), input)
}

describe('read-only shell rule', () => {
  const shell = (command: string): HookRun =>
    runGuard(['Read', 'Bash(read-only)'], hookInput('Bash', { command }))

  it.each([
    'ls',
    'ls -la ~/acme',
    'pwd',
    'find . -name "*.ts" -type f',
    "find ~/acme -maxdepth 2 -name '*.md'",
    'find src/* -newer package.json',
    "grep -rn 'foo bar' src",
    'rg -n --glob "*.ts" TODO',
    'cat README.md',
    'head -n 20 docs/design.md',
    'tail -5 log.txt',
    'wc -l src/main/claude/guard.ts',
    'date +%Y-%m-%d',
    'which node',
    'file package.json',
    'stat package.json',
    'tree -L 2 src',
    'git log --oneline -10',
    'git -C ~/acme/app log --since=yesterday',
    'git --no-pager diff HEAD~1',
    'git status --short',
    'git show HEAD:package.json',
    'git branch',
    'git branch -a',
    'git branch -vv',
    'git branch --list "feat/*"',
    'git branch --contains main',
    'git remote',
    'git remote -v',
    'git remote get-url origin',
    'git rev-parse --abbrev-ref HEAD',
    'git ls-files src',
    'git blame -L 10,20 README.md',
    'git describe --tags',
    'git tag',
    'git tag -l "v1.*"',
    'gh pr list --author @me',
    'gh pr view 123 --json title,body',
    'gh pr checks 123',
    'gh pr diff 123',
    'gh issue list -R acme/app',
    'gh run view 456 --log-failed',
    'gh repo view acme/app',
    'gh release list',
    'gh workflow list',
    'gh search prs --author @me --state open',
    'gh auth status',
    'gh api repos/x/y',
    'gh api repos/x/y/pulls --paginate -q .[].title',
    'gh api -X GET search/issues',
    'gh api --method=get user'
  ])('allows %s', (command) => {
    expect(shell(command)).toMatchObject({ status: 0, decision: undefined })
  })

  it.each([
    ['rm -rf ~', 'rm is not on the read-only list'],
    ['/bin/rm -rf ~', '/bin/rm is not on the read-only list'],
    ['/bin/ls', '/bin/ls is not on the read-only list'],
    ['FOO=1 ls', 'FOO=1 is not on the read-only list'],
    ['echo hi', 'echo is not on the read-only list'],
    ['ls; rm -rf ~', 'only one simple command'],
    ['ls && rm x', 'only one simple command'],
    ['ls | sh', 'only one simple command'],
    ['cat $(echo x)', 'only one simple command'],
    ['cat `whoami`', 'only one simple command'],
    ['cat "$HOME/x"', 'only one simple command'],
    ['ls > out.txt', 'only one simple command'],
    ['cat < in.txt', 'only one simple command'],
    ['ls\nrm x', 'only one simple command'],
    ['ls &', 'only one simple command'],
    ['ls (x)', 'only one simple command'],
    ["cat 'unclosed", 'could not be read safely'],
    ['cat "a\\"b"', 'could not be read safely'],
    ['cat a\\ b', 'could not be read safely'],
    ['find * -print', 'could not be read safely'],
    ['ls # comment', 'could not be read safely'],
    ['find . -exec rm {} +', 'only one simple command'],
    ['find . -exec rm x', 'find -exec is not allowed'],
    ['find . -execdir rm x', 'find -execdir is not allowed'],
    ['find . -delete', 'find -delete is not allowed'],
    ['find . -ok rm', 'find -ok is not allowed'],
    ['find . -okdir rm', 'find -okdir is not allowed'],
    ['find . -fprint out', 'find -fprint is not allowed'],
    ['find . -fprint0 out', 'find -fprint0 is not allowed'],
    ['find . -fprintf out %p', 'find -fprintf is not allowed'],
    ['find . -fls out', 'find -fls is not allowed'],
    ['rg --pre cat x', 'rg --pre is not allowed'],
    ['rg --pre=cat x', 'rg --pre=cat is not allowed'],
    ["rg --pre-glob '*.gz' x", 'rg --pre-glob is not allowed'],
    ['tree -o out.txt', 'tree -o is not allowed'],
    ['file -C -m magic', 'file -C is not allowed'],
    ['date -s 12:00', 'date -s is not allowed'],
    ['git push', 'git push is not on the read-only list'],
    ['git commit -m x', 'git commit is not on the read-only list'],
    ['git', 'git needs a command'],
    ['git -c core.pager=sh log', 'git -c is not on the read-only list'],
    ['git --git-dir=/x log', 'git --git-dir=/x is not on the read-only list'],
    ['git --exec-path=/x log', 'git --exec-path=/x is not on the read-only list'],
    ['git -C', 'git -C needs a folder'],
    ['git -C dir push', 'git push is not on the read-only list'],
    ['git log --output=x.txt', 'git --output=x.txt is not allowed'],
    ['git diff --output x.txt', 'git --output is not allowed'],
    ['git diff --ext-diff', 'git --ext-diff is not allowed'],
    ['git show --textconv HEAD', 'git --textconv is not allowed'],
    ['git branch new-feature', 'git branch may only list branches'],
    ['git branch -d old', 'git branch -d is not allowed'],
    ['git branch -D old', 'git branch -D is not allowed'],
    ['git branch -vd old', 'git branch -vd is not allowed'],
    ['git branch -m a b', 'git branch -m is not allowed'],
    ['git branch -M a b', 'git branch -M is not allowed'],
    ['git branch -c a b', 'git branch -c is not allowed'],
    ['git branch -C a b', 'git branch -C is not allowed'],
    ['git branch -u origin/main', 'git branch -u is not allowed'],
    ['git branch --delete old', 'git branch --delete is not allowed'],
    ['git branch --move a b', 'git branch --move is not allowed'],
    ['git branch --copy a b', 'git branch --copy is not allowed'],
    ['git branch --set-upstream-to=origin/main', 'git branch --set-upstream-to=origin/main'],
    ['git tag v2', 'git tag may only list tags'],
    ['git tag -d v1', 'git tag -d is not allowed'],
    ['git tag -a v2 -m x', 'git tag -a is not allowed'],
    ['git tag -s v2', 'git tag -s is not allowed'],
    ['git tag -m x v2', 'git tag -m is not allowed'],
    ['git tag -f v1', 'git tag -f is not allowed'],
    ['git remote add evil https://x', 'git remote may only use'],
    ['git remote remove origin', 'git remote may only use'],
    ['git remote set-url origin x', 'git remote may only use'],
    ['gh pr create --fill', 'gh pr create is not on the read-only list'],
    ['gh pr merge 1', 'gh pr merge is not on the read-only list'],
    ['gh issue close 1', 'gh issue close is not on the read-only list'],
    ['gh repo delete x', 'gh repo delete is not on the read-only list'],
    ['gh pr view 1 --web', 'gh --web is not allowed'],
    ['gh pr view 1 -w', 'gh -w is not allowed'],
    ['gh search prs --web', 'gh --web is not allowed'],
    ['gh auth token', 'gh auth token is not on the read-only list'],
    ['gh auth status --show-token', 'gh auth status --show-token is not allowed'],
    ['gh auth status -t', 'gh auth status -t is not allowed'],
    ['gh api -X POST repos/x/y/issues', 'gh api may only send GET requests'],
    ['gh api -XDELETE repos/x/y', 'gh api may only send GET requests'],
    ['gh api --method PATCH repos/x/y', 'gh api may only send GET requests'],
    ['gh api --method=PUT repos/x/y', 'gh api may only send GET requests'],
    ['gh api repos/x/y/issues -f title=x', 'gh api -f is not allowed'],
    ['gh api repos/x/y/issues -F title=x', 'gh api -F is not allowed'],
    ['gh api repos/x/y/issues -ftitle=x', 'gh api -ftitle=x is not allowed'],
    ['gh api graphql --field query=x', 'gh api --field is not allowed'],
    ['gh api graphql --raw-field query=x', 'gh api --raw-field is not allowed'],
    ['gh api repos/x/y --input body.json', 'gh api --input is not allowed'],
    ['gh api -iX POST repos/x/y', 'gh api -iX is not allowed']
  ])('denies %s', (command, reason) => {
    const run = shell(command)

    expect(run.decision).toBe('deny')
    expect(run.reason).toContain(reason)
    expect(run.reason).toContain('Daybreak blocked this Bash command')
  })

  it('denies Bash when the rule is not on the list', () => {
    const run = runGuard(['Read'], hookInput('Bash', { command: 'ls' }))

    expect(run.reason).toBe('Daybreak blocked Bash: this run may only use Read.')
  })

  it('does not let the rule allow other tools', () => {
    expect(runGuard(['Bash(read-only)'], hookInput('Write', { command: 'ls' })).decision).toBe(
      'deny'
    )
  })
})

describe('read-only guard hook', () => {
  it('stays silent for allowed tools so the normal permission flow applies', () => {
    const run = runGuard(['Read', 'Grep'], hookInput('Read', { file_path: '/tmp/x' }))

    expect(run).toMatchObject({ status: 0, decision: undefined })
  })

  it('denies tools that are not on the list, with a reason', () => {
    const run = runGuard(['Read', 'Grep'], hookInput('Write', { file_path: '/tmp/x' }))

    expect(run.status).toBe(0)
    expect(run.decision).toBe('deny')
    expect(run.reason).toBe('Daybreak blocked Write: this run may only use Read, Grep.')
  })

  it('matches a trailing * as a tool name prefix', () => {
    expect(runGuard(['mcp__slack__read_*'], hookInput('mcp__slack__read_channel')).decision).toBe(
      undefined
    )
    expect(runGuard(['mcp__slack__read_*'], hookInput('mcp__slack__send_message')).decision).toBe(
      'deny'
    )
  })

  it('allows scoped Bash commands but never chained ones', () => {
    const rules = ['Bash(git log *)']

    expect(runGuard(rules, hookInput('Bash', { command: 'git log --oneline' })).decision).toBe(
      undefined
    )
    expect(runGuard(rules, hookInput('Bash', { command: 'git push' })).decision).toBe('deny')
    expect(runGuard(rules, hookInput('Bash', { command: 'git log; rm -rf ~' })).decision).toBe(
      'deny'
    )
    expect(runGuard(rules, hookInput('Bash', { command: 'git log $(rm -rf ~)' })).decision).toBe(
      'deny'
    )
    expect(runGuard(rules, hookInput('Read')).decision).toBe('deny')
  })

  it('denies everything when the list is empty', () => {
    expect(runGuard([], hookInput('Read')).reason).toContain('may only use no tools')
  })

  it('blocks with exit 2 when the input is broken', () => {
    const run = runGuard(['Read'], 'not json')

    expect(run.status).toBe(2)
    expect(run.stderr).toContain('Daybreak guard failed')
  })

  it('blocks with exit 2 when no allowlist is passed', () => {
    const run = runHookCommand(`'${process.execPath}' '${guard.scriptPath}'`, hookInput('Read'))

    expect(run.status).toBe(2)
  })

  it('quotes tool rules that contain quotes and spaces', () => {
    const rules = ["Bash(echo 'hi there')"]

    expect(runGuard(rules, hookInput('Bash', { command: "echo 'hi there'" })).decision).toBe(
      undefined
    )
  })
})

describe('guarded run options', () => {
  it('installs the guard as a blocking PreToolUse hook for every tool', () => {
    const { settings } = readOnlyRunOptions(guard, [])

    expect(settings).toMatchObject({
      hooks: {
        PreToolUse: [
          { matcher: '*', hooks: [{ type: 'command', timeout: 30, onFailure: 'block' }] }
        ]
      }
    })
  })

  it('gives read-only runs only read tools, in dontAsk mode', () => {
    const options = readOnlyRunOptions(guard, ['mcp__github__list_pull_requests'])

    expect(options.permissionMode).toBe('dontAsk')
    expect(options.allowedTools).toEqual([
      'Read',
      'Grep',
      'Glob',
      'WebSearch',
      'WebFetch',
      'ToolSearch',
      'mcp__github__list_pull_requests',
      'Bash'
    ])
  })

  it.each([
    ['source and summary runs', readOnlyRunOptions(guard, [])],
    ['read-only agent steps', readOnlyStepOptions(guard, [], '/tmp/step')],
    ['builder chats', builderRunOptions(guard, '/tmp/routines', '/tmp/routines/routines/journal')]
  ])('lets %s use read-only shell commands and nothing else in Bash', (_, options) => {
    const command = hookCommand(options)

    expect(options.allowedTools).toContain('Bash')
    expect(runHookCommand(command, hookInput('Bash', { command: 'ls ~/acme' })).decision).not.toBe(
      'deny'
    )
    expect(runHookCommand(command, hookInput('Bash', { command: 'rm -rf ~' })).decision).toBe(
      'deny'
    )
    expect(runHookCommand(command, hookInput('Bash', { command: 'git push' })).decision).toBe(
      'deny'
    )
  })

  it('stays silent for read-only shell in source runs, so --allowedTools Bash lets it through', () => {
    const command = hookCommand(readOnlyRunOptions(guard, []))

    expect(runHookCommand(command, hookInput('Bash', { command: 'git status' }))).toMatchObject({
      status: 0,
      decision: undefined
    })
  })

  it('keeps a routine Bash pattern working next to the read-only shell', () => {
    const command = hookCommand(readOnlyRunOptions(guard, ['Bash(npm view *)']))

    expect(runHookCommand(command, hookInput('Bash', { command: 'npm view react' })).decision).toBe(
      undefined
    )
    expect(runHookCommand(command, hookInput('Bash', { command: 'npm install' })).decision).toBe(
      'deny'
    )
  })

  it('finds the script in resources when packaged', () => {
    expect(
      guardScriptPath({ isPackaged: true, resourcesPath: '/App/Resources', appPath: '/x' })
    ).toBe('/App/Resources/claude-guard.mjs')
  })
})

describe('builder guard', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'daybreak-guard-')))
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'daybreak-outside-')))
  mkdirSync(join(root, 'routines', 'journal'), { recursive: true })
  mkdirSync(join(root, 'sources'), { recursive: true })
  symlinkSync(outside, join(root, 'routines', 'escape'))
  const journal = join(root, 'routines', 'journal')
  mkdirSync(join(journal, 'view'))
  mkdirSync(join(root, 'routines', 'standup'))
  for (const file of ['old.md', 'older.md', 'a b.md', 'view/app.js']) {
    writeFileSync(join(journal, file), '')
  }
  writeFileSync(join(root, 'routines', 'standup', 'plan.md'), '')
  writeFileSync(join(outside, 'secret.md'), '')
  symlinkSync(join(outside, 'secret.md'), join(journal, 'link.md'))
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const options = builderRunOptions(guard, root, journal)
  const command = hookCommand(options)
  const decide = (tool: string, input: object): string | undefined =>
    runHookCommand(command, hookInput(tool, input)).decision
  const removeIn = (cwd: string, line: string): HookRun =>
    runHookCommand(
      command,
      JSON.stringify({ ...JSON.parse(hookInput('Bash', { command: line })), cwd })
    )

  it('allows Write and Edit inside sources/ and routines/', () => {
    expect(decide('Write', { file_path: join(root, 'routines/journal/plan.md') })).toBe('allow')
    expect(decide('Edit', { file_path: join(root, 'sources/github/source.md') })).toBe('allow')
    expect(decide('Write', { file_path: join(root, 'routines/new/view/app.js') })).toBe('allow')
  })

  it('refuses writes anywhere else, also through .. or a symlink', () => {
    expect(decide('Write', { file_path: join(root, 'CATALOG.md') })).toBe('deny')
    expect(decide('Write', { file_path: join(root, 'items/x/proposal.json') })).toBe('deny')
    expect(decide('Write', { file_path: join(root, '.git/config') })).toBe('deny')
    expect(decide('Edit', { file_path: join(root, 'routines/../../evil.md') })).toBe('deny')
    expect(decide('Write', { file_path: join(root, 'routines') })).toBe('deny')
    expect(decide('Write', { file_path: join(root, 'routines/escape/x.md') })).toBe('deny')
    expect(decide('Write', { file_path: '/etc/hosts' })).toBe('deny')
    expect(decide('Write', {})).toBe('deny')
  })

  it('resolves relative paths against the session folder', () => {
    const input = (path: string): string =>
      JSON.stringify({ ...JSON.parse(hookInput('Write', { file_path: path })), cwd: root })
    expect(runHookCommand(command, input('routines/journal/plan.md')).decision).toBe('allow')
    expect(runHookCommand(command, input('../outside.md')).decision).toBe('deny')
  })

  it('approves read tools and MCP read tools, and blocks the rest', () => {
    expect(decide('Read', { file_path: '/etc/hosts' })).toBe('allow')
    expect(decide('ToolSearch', { query: 'select:mcp__atlassian__getConfluencePage' })).toBe(
      'allow'
    )
    expect(decide('mcp__atlassian__getJiraIssue', {})).toBe('allow')
    expect(decide('mcp__plugin_slack_slack__slack_read_channel', {})).toBe('allow')
    expect(decide('mcp__github__list_pull_requests', {})).toBe('allow')
    expect(decide('mcp__atlassian__executeRead', {})).toBe('allow')
    expect(decide('mcp__atlassian__discover', {})).toBe('allow')
    expect(decide('mcp__atlassian__createJiraIssue', {})).toBe('deny')
    expect(decide('mcp__atlassian__executeWrite', {})).toBe('deny')
    expect(decide('mcp__atlassian__executeDestructive', {})).toBe('deny')
    expect(decide('mcp__plugin_slack_slack__slack_send_message', {})).toBe('deny')
    expect(decide('Bash', { command: 'ls' })).toBe('allow')
    expect(decide('Bash', { command: 'rm -rf routines' })).toBe('deny')
    expect(decide('Task', {})).toBe('deny')
  })

  it('lets the chat remove files in the folder it builds, named one by one', () => {
    expect(removeIn(journal, 'rm old.md').decision).toBe('allow')
    expect(removeIn(journal, 'rm old.md older.md view/app.js').decision).toBe('allow')
    expect(removeIn(journal, `rm ${join(journal, 'old.md')}`).decision).toBe('allow')
    expect(removeIn(journal, "rm 'a b.md'").decision).toBe('allow')
    expect(removeIn(root, 'rm routines/journal/old.md').decision).toBe('allow')
  })

  it('refuses rm with flags, globs, folders, links, missing files or files elsewhere', () => {
    for (const bad of [
      'rm',
      'rm -f old.md',
      'rm -r view',
      'rm -- old.md',
      'rm *.md',
      'rm ol?.md',
      'rm view',
      'rm link.md',
      'rm missing.md',
      'rm ../standup/plan.md',
      `rm ${join(outside, 'secret.md')}`,
      'rm old.md; rm older.md',
      'rm old.md && ls',
      'unlink old.md'
    ]) {
      expect(removeIn(journal, bad).decision, bad).toBe('deny')
    }
    expect(removeIn(journal, 'rm -rf view').reason).toContain('no flags')
    expect(removeIn(journal, 'rm ../standup/plan.md').reason).toContain('outside')
  })

  it('lets the CLI allow the file tools and Bash; the hook does the real check', () => {
    expect(options.permissionMode).toBe('dontAsk')
    expect(options.allowedTools).toEqual(expect.arrayContaining(['Read', 'Write', 'Edit', 'Bash']))
  })
})

describe('read-only agent step guard', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'daybreak-step-guard-')))
  const stepDir = join(root, 'runs', '2026-11-05', 'journal', '0800-abcd', 'analyse')
  mkdirSync(stepDir, { recursive: true })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  const options = readOnlyStepOptions(guard, ['mcp__github__search_code'], stepDir)
  const command = hookCommand(options)
  const decide = (tool: string, input: object = {}): string | undefined =>
    runHookCommand(command, hookInput(tool, input)).decision

  it('lets the step write only its own output files', () => {
    expect(decide('Write', { file_path: join(stepDir, 'output.md') })).toBe('allow')
    expect(decide('Edit', { file_path: join(stepDir, 'things.json') })).toBe('allow')
    expect(decide('Write', { file_path: join(root, 'routines/journal/prompt.md') })).toBe('deny')
    expect(decide('Write', { file_path: join(stepDir, '../other/output.md') })).toBe('deny')
  })

  it('allows reads, MCP reads and its own tools, and blocks writes', () => {
    expect(decide('Read', { file_path: '/etc/hosts' })).toBe('allow')
    expect(decide('mcp__atlassian__getJiraIssue')).toBe('allow')
    expect(decide('mcp__github__search_code')).toBe('allow')
    expect(decide('mcp__atlassian__createJiraIssue')).toBe('deny')
    expect(decide('Bash', { command: 'git log' })).toBe('allow')
    expect(decide('Bash', { command: 'git push' })).toBe('deny')
    expect(options.permissionMode).toBe('dontAsk')
    expect(options.allowedTools).toEqual(
      expect.arrayContaining(['Read', 'Bash', 'Write', 'Edit', 'mcp__github__search_code'])
    )
  })
})
