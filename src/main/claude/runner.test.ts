import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ClaudeEvent } from './events'
import { buildClaudeArgs, runClaude, startClaudeRun, type ClaudeRunOptions } from './runner'

const FAKE_DIR = resolve('test/fake-claude')
const FAKE_CLAUDE = join(FAKE_DIR, 'claude')
const SESSION = '3f0c2b9e-8d4a-4c1e-9f2a-6b7c8d9e0f11'

interface Recording {
  argv: string[]
  cwd: string
  envKeys: string[]
}

let workDir: string
let recordPath: string

beforeEach(() => {
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'daybreak-claude-')))
  recordPath = join(workDir, 'record.json')
})

function options(fixture: string, extra: Partial<ClaudeRunOptions> = {}): ClaudeRunOptions {
  return {
    prompt: 'Make the plan',
    cwd: workDir,
    binary: FAKE_CLAUDE,
    env: { ...process.env, FAKE_CLAUDE_FIXTURE: fixture, FAKE_CLAUDE_RECORD: recordPath },
    ...extra
  }
}

function recording(): Recording {
  return JSON.parse(readFileSync(recordPath, 'utf8'))
}

describe('claude runner', () => {
  const savedKey = process.env.ANTHROPIC_API_KEY
  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = savedKey
  })

  it('runs a plan to success and returns typed events and the plan', async () => {
    const run = startClaudeRun(options('success-plan', { session: { mode: 'new', id: SESSION } }))
    const seen: ClaudeEvent[] = []
    for await (const event of run.events()) seen.push(event)
    const outcome = await run.done

    expect(seen.map((event) => event.type)).toEqual([
      'init',
      'text',
      'tool-use',
      'tool-result',
      'text',
      'result'
    ])
    expect(seen[2]).toMatchObject({ name: 'Read', id: 'toolu_01' })
    expect(seen[3]).toMatchObject({
      toolUseId: 'toolu_01',
      content: '- PR #12 Fix login (no ticket)'
    })
    expect(outcome).toMatchObject({ status: 'success', sessionId: SESSION, exitCode: 0 })
    expect(outcome.result).toMatchObject({
      costUsd: 0.0421,
      numTurns: 2,
      usage: { inputTokens: 320, outputTokens: 130, cacheReadInputTokens: 1000 }
    })

    expect(outcome.text).toContain('mcp__atlassian__createJiraIssue')
  })

  it('passes the flags, cwd and a clean environment to the CLI', async () => {
    process.env.ANTHROPIC_API_KEY = 'must-not-leak'
    await runClaude({
      ...options('success-plan'),
      env: {
        ...process.env,
        FAKE_CLAUDE_FIXTURE: 'success-plan',
        FAKE_CLAUDE_RECORD: recordPath,
        CLAUDE_CODE_OAUTH_TOKEN: 'must-not-leak'
      },
      model: 'opus',
      session: { mode: 'new', id: SESSION },
      permissionMode: 'dontAsk',
      allowedTools: ['Read', 'Bash(git log *)'],
      addDirs: ['/tmp/a', '/tmp/b'],
      settings: { hooks: {} }
    })

    const { argv, cwd, envKeys } = recording()
    expect(argv).toEqual([
      '-p',
      'Make the plan',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'opus',
      '--session-id',
      SESSION,
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      'Read',
      'Bash(git log *)',
      '--add-dir',
      '/tmp/a',
      '--add-dir',
      '/tmp/b',
      '--settings',
      '{"hooks":{}}'
    ])
    expect(cwd).toBe(workDir)
    expect(envKeys).not.toContain('ANTHROPIC_API_KEY')
    expect(envKeys).not.toContain('CLAUDE_CODE_OAUTH_TOKEN')
  })

  it('limits the built-in tools and skips saving the session when asked', () => {
    const args = buildClaudeArgs({
      prompt: 'Poll',
      cwd: workDir,
      tools: ['ToolSearch'],
      noSessionPersistence: true
    })
    expect(args).toContain('--no-session-persistence')
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual([
      '--tools',
      'ToolSearch'
    ])
    expect(buildClaudeArgs({ prompt: 'Run', cwd: workDir })).not.toContain('--tools')
  })

  it('loads no built-in tools and no MCP servers when asked', () => {
    const args = buildClaudeArgs({
      prompt: 'Think',
      cwd: workDir,
      tools: [],
      strictMcpConfig: true
    })
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual([
      '--tools',
      ''
    ])
    expect(args).toContain('--strict-mcp-config')
    expect(buildClaudeArgs({ prompt: 'Run', cwd: workDir })).not.toContain('--strict-mcp-config')
  })

  it('finds `claude` on PATH by default', async () => {
    const outcome = await runClaude({
      ...options('resumed'),
      binary: undefined,
      env: {
        ...process.env,
        PATH: `${FAKE_DIR}:${process.env.PATH}`,
        FAKE_CLAUDE_FIXTURE: 'resumed',
        FAKE_CLAUDE_RECORD: recordPath
      }
    })

    expect(outcome.status).toBe('success')
  })

  it('resumes a session', async () => {
    const outcome = await runClaude(
      options('resumed', { session: { mode: 'resume', id: SESSION } })
    )

    expect(recording().argv).toContain('--resume')
    expect(recording().argv).not.toContain('--session-id')
    expect(outcome).toMatchObject({
      status: 'success',
      sessionId: SESSION,
      text: 'Picking up where we left off: the ticket is already created.'
    })
  })

  it('keeps a prompt that starts with a dash from being read as a flag', async () => {
    await runClaude(options('resumed', { prompt: '---\ntitle: x\n---' }))

    expect(recording().argv[1]).toBe('\n---\ntitle: x\n---')
  })

  it('reports an error result with its errors and stderr', async () => {
    const outcome = await runClaude(options('error-result'))

    expect(outcome).toMatchObject({
      status: 'error',
      exitCode: 1,
      error: 'Reached maximum number of turns (1)',
      stderr: 'something went wrong\n'
    })
    expect(outcome.result?.permissionDenials).toHaveLength(1)
  })

  it('detects the usage limit and when it resets', async () => {
    const outcome = await runClaude(options('usage-limit'))

    expect(outcome.status).toBe('usage-limit')
    expect(outcome.usageLimit?.resetsAt).toEqual(new Date(1762390800 * 1000))
  })

  it('detects the older "usage limit reached|<epoch>" wording', async () => {
    const outcome = await runClaude(options('usage-limit-legacy'))

    expect(outcome.status).toBe('usage-limit')
    expect(outcome.usageLimit?.resetsAt).toEqual(new Date(1762390800 * 1000))
  })

  it('cancels a run that hangs', async () => {
    const run = startClaudeRun(options('killed'))
    const texts: string[] = []
    run.onEvent((event) => {
      if (event.type === 'text') {
        texts.push(event.text)
        run.cancel()
      }
    })
    const outcome = await run.done

    expect(texts).toEqual(['Working on it.'])
    expect(outcome).toMatchObject({
      status: 'cancelled',
      signal: 'SIGTERM',
      sessionId: expect.any(String)
    })
  })

  it('kills with SIGKILL when SIGTERM is ignored', async () => {
    const run = startClaudeRun({
      ...options('killed'),
      env: { ...process.env, FAKE_CLAUDE_FIXTURE: 'killed', FAKE_CLAUDE_IGNORE_SIGTERM: '1' },
      killGraceMs: 100
    })
    run.onEvent((event) => event.type === 'text' && run.cancel())
    const outcome = await run.done

    expect(outcome).toMatchObject({ status: 'cancelled', signal: 'SIGKILL' })
  })

  it('reports a missing binary as an error', async () => {
    const outcome = await runClaude(options('success-plan', { binary: join(workDir, 'nope') }))

    expect(outcome.status).toBe('error')
    expect(outcome.error).toContain('ENOENT')
  })

  it('treats a run that exits without a result as an error', async () => {
    const fixture = join(workDir, 'no-result.ndjson')
    writeFileSync(
      fixture,
      readFileSync(join(FAKE_DIR, 'fixtures', 'killed.ndjson'), 'utf8').split('\n')[0]
    )
    const outcome = await runClaude(options(fixture))

    expect(outcome).toMatchObject({ status: 'error', exitCode: 0 })
    expect(outcome.error).toContain('without a result')
  })
})
