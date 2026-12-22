/**
 * Recorded-style `stream-json` output for the fake `claude`, made from code
 * so the demo's answers always match its routines.
 */

type Step =
  | { text: string }
  | { tool: string; input: Record<string, unknown>; output: string }
  | { write: { path: string; content: string; mode?: string } }
  | { writeEach: { pattern: string; path: string; content: string; mode?: string } }
  | { capture: { name: string; pattern: string } }
  | { sleep: number }

const SESSION = '__SESSION_ID__'

function line(value: unknown): string {
  return JSON.stringify(value)
}

export function streamJson(model: string, steps: Step[], result: string): string {
  let n = 0
  const uuid = (): string => `d0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
  const lines = [
    line({
      type: 'system',
      subtype: 'init',
      uuid: uuid(),
      session_id: SESSION,
      apiKeySource: 'none',
      claude_code_version: '2.1.300',
      cwd: '/tmp/routines',
      tools: ['Read', 'Grep', 'Glob', 'Write', 'Edit'],
      mcp_servers: [],
      model,
      permissionMode: 'dontAsk',
      slash_commands: [],
      output_style: 'default',
      skills: [],
      plugins: []
    })
  ]
  const assistant = (content: unknown[]): string =>
    line({
      type: 'assistant',
      uuid: uuid(),
      session_id: SESSION,
      parent_tool_use_id: null,
      message: {
        id: `msg_${n}`,
        type: 'message',
        role: 'assistant',
        model,
        content,
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 40 }
      }
    })
  for (const step of steps) {
    if ('sleep' in step) lines.push(line({ fake: { sleep: step.sleep } }))
    else if ('write' in step) lines.push(line({ fake: { write: step.write } }))
    else if ('writeEach' in step) lines.push(line({ fake: { writeEach: step.writeEach } }))
    else if ('capture' in step) lines.push(line({ fake: { capture: step.capture } }))
    else if ('text' in step) lines.push(assistant([{ type: 'text', text: step.text }]))
    else {
      const id = `toolu_${n}`
      lines.push(assistant([{ type: 'tool_use', id, name: step.tool, input: step.input }]))
      lines.push(
        line({
          type: 'user',
          uuid: uuid(),
          session_id: SESSION,
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: id, content: step.output, is_error: false }
            ]
          }
        })
      )
    }
  }
  lines.push(
    line({
      type: 'result',
      subtype: 'success',
      uuid: uuid(),
      session_id: SESSION,
      is_error: false,
      duration_ms: 2000,
      duration_api_ms: 1800,
      num_turns: steps.length + 1,
      result,
      stop_reason: 'end_turn',
      total_cost_usd: 0,
      usage: {
        input_tokens: 200,
        output_tokens: 80,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0
      },
      modelUsage: {},
      permission_denials: []
    })
  )
  return `${lines.join('\n')}\n`
}

/**
 * Finds the step folder in the output contract that the engine adds to agent
 * and retro prompts ("`<dir>/output.md`: what you found or did"). The summary
 * prompt also names output.md files, but of other steps, so the words after
 * the path matter.
 */
const STEP_DIR = '`([^`\\n]+)/output\\.md`: what you (?:found|learned)'

/**
 * An agent step: writes its files into the step folder named in its prompt,
 * output.md last, as the contract asks. A prompt with no step folder (a source
 * or a builder message) gets only the final text.
 */
export function agentFixture(files: Record<string, string>, result: string): string {
  const { 'output.md': output, ...others } = files
  const write = (name: string, content: string): Step => ({
    write: { path: `__STEP_DIR__/${name}`, content }
  })
  return streamJson(
    'claude-opus-4-1',
    [
      { capture: { name: 'STEP_DIR', pattern: STEP_DIR } },
      { sleep: 600 },
      { text: 'Reading the inputs.' },
      { sleep: 600 },
      ...Object.entries(others).map(([name, content]) => write(name, content)),
      ...(output === undefined ? [] : [write('output.md', output)])
    ],
    result
  )
}

export function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function sourceFixture(markdown: string): string {
  return streamJson(
    'claude-sonnet-4-5',
    [{ sleep: 500 }, { text: 'Collecting the data.' }, { sleep: 500 }],
    markdown
  )
}

export function summaryFixture(summary: string): string {
  return streamJson('claude-sonnet-4-5', [{ sleep: 400 }], summary)
}

export function builderFixture(steps: Step[], finalText: string): string {
  return streamJson('claude-opus-4-1', [...steps, { text: finalText }], finalText)
}
