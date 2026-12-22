import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { claudeCommand, interactiveClaudeCommand, shellQuote } from './shell'

// A shell function named `claude` shadows the real CLI, so these tests only see the arguments.
function argsSeenByClaude(command: string): string[] {
  const script = `claude() { for a in "$@"; do printf '%s\\0' "$a"; done; }; ${command}`
  const out = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
  return out.split('\0').slice(0, -1)
}

const hostile = [
  `it's`,
  `"; rm -rf ~; echo "`,
  '$(touch /tmp/pwned) `id` $HOME',
  "'''",
  'a\\b',
  '* ? [x] ~ & | ; < > ( ) { } !'
]

describe('shellQuote', () => {
  it.each(hostile)('keeps %j as one literal argument', (value) => {
    const out = execFileSync('/bin/sh', ['-c', `printf '%s' ${shellQuote(value)}`], {
      encoding: 'utf8'
    })
    expect(out).toBe(value)
  })
})

describe('claudeCommand', () => {
  it('starts a new session when there is nothing to resume', () => {
    expect(argsSeenByClaude(claudeCommand('Read context.md'))).toEqual(['Read context.md'])
  })

  it('resumes the session with the first message', () => {
    expect(argsSeenByClaude(claudeCommand('Read context.md', 'abc-123'))).toEqual([
      '--resume',
      'abc-123',
      'Read context.md'
    ])
  })

  it.each(hostile)('passes the hostile message %j through unchanged', (message) => {
    expect(argsSeenByClaude(claudeCommand(message, 's1'))).toEqual(['--resume', 's1', message])
  })

  it('turns control characters and newlines into spaces, so they never act as key presses', () => {
    expect(argsSeenByClaude(claudeCommand('one\ntwo\u0003three\r'))).toEqual(['one two three'])
  })

  it('keeps a message that starts with a dash from being read as a flag', () => {
    expect(argsSeenByClaude(claudeCommand('--dangerously-skip-permissions'))).toEqual([
      ' --dangerously-skip-permissions'
    ])
  })

  it('rejects a session id that is not a plain id', () => {
    expect(() => claudeCommand('hi', 'x; rm -rf ~')).toThrow('Invalid Claude session id')
  })
})

describe('interactiveClaudeCommand', () => {
  const base = {
    sessionId: '0b4e6a3c-1f2d-4e5a-9b8c-7d6e5f4a3b2c',
    model: 'opus',
    chrome: false,
    addDir: '/tmp/it s',
    firstMessage: "Read /tmp/it's/prompt.md and do it."
  }

  it('gives a step that can write auto mode, Chrome when asked, and its folder', () => {
    expect(
      argsSeenByClaude(
        interactiveClaudeCommand({ ...base, chrome: true, permissions: { kind: 'write' } })
      )
    ).toEqual([
      '--session-id',
      base.sessionId,
      '--model',
      'opus',
      '--add-dir',
      '/tmp/it s',
      '--chrome',
      '--permission-mode',
      'auto',
      base.firstMessage
    ])
  })

  it('gives a read-only step the guard and puts the message before --allowedTools', () => {
    const settings = { hooks: { PreToolUse: [{ matcher: '*' }] }, note: "it's" }
    const args = argsSeenByClaude(
      interactiveClaudeCommand({
        ...base,
        permissions: { kind: 'read-only', settings, allowedTools: ['Read', 'Write(/tmp/it s)'] }
      })
    )
    expect(args).toEqual([
      '--session-id',
      base.sessionId,
      '--model',
      'opus',
      '--add-dir',
      '/tmp/it s',
      '--settings',
      JSON.stringify(settings),
      base.firstMessage,
      '--allowedTools',
      'Read',
      'Write(/tmp/it s)'
    ])
  })

  it('rejects a session id that is not a plain id', () => {
    expect(() =>
      interactiveClaudeCommand({
        ...base,
        sessionId: 'x; rm -rf ~',
        permissions: { kind: 'write' }
      })
    ).toThrow('Invalid Claude session id')
  })
})
