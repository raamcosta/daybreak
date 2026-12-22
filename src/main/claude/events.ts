import { z } from 'zod'

/**
 * Typed events read from `claude -p --output-format stream-json --verbose`.
 * Each NDJSON line becomes zero or more events. Lines we don't model become
 * `other`, so nothing the CLI prints is silently lost.
 */

export interface ClaudeUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export interface InitEvent {
  type: 'init'
  sessionId: string
  model?: string
  cwd?: string
  tools: string[]
  permissionMode?: string
}

export interface TextEvent {
  type: 'text'
  sessionId?: string
  text: string
  /** Set when the message comes from a subagent. */
  parentToolUseId: string | null
}

export interface ToolUseEvent {
  type: 'tool-use'
  sessionId?: string
  id: string
  name: string
  input: unknown
  parentToolUseId: string | null
}

export interface ToolResultEvent {
  type: 'tool-result'
  sessionId?: string
  toolUseId: string
  content: string
  isError: boolean
  parentToolUseId: string | null
}

/** An assistant message that carries an API error, e.g. `rate_limit`. */
export interface AssistantErrorEvent {
  type: 'assistant-error'
  sessionId?: string
  error: string
  text: string
}

export interface RateLimitEvent {
  type: 'rate-limit'
  sessionId?: string
  status: string
  resetsAt?: Date
}

export interface ResultEvent {
  type: 'result'
  sessionId: string
  subtype: string
  isError: boolean
  /** The final text. Missing on error subtypes such as `error_max_turns`. */
  text?: string
  errors: string[]
  costUsd?: number
  usage?: ClaudeUsage
  numTurns?: number
  durationMs?: number
  permissionDenials: unknown[]
  apiErrorStatus?: number | null
}

export interface OtherEvent {
  type: 'other'
  raw: Record<string, unknown>
}

export interface ParseErrorEvent {
  type: 'parse-error'
  line: string
}

export type ClaudeEvent =
  | InitEvent
  | TextEvent
  | ToolUseEvent
  | ToolResultEvent
  | AssistantErrorEvent
  | RateLimitEvent
  | ResultEvent
  | OtherEvent
  | ParseErrorEvent

const InitLine = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  session_id: z.string(),
  model: z.string().optional(),
  cwd: z.string().optional(),
  tools: z.array(z.string()).default([]),
  permissionMode: z.string().optional()
})

const ContentBlock = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.unknown()
  }),
  z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    content: z.unknown().optional(),
    is_error: z.boolean().optional()
  }),
  z.object({ type: z.string() })
])

const MessageLine = z.object({
  type: z.enum(['assistant', 'user']),
  session_id: z.string().optional(),
  parent_tool_use_id: z.string().nullable().default(null),
  error: z.string().optional(),
  message: z.object({
    content: z.union([z.string(), z.array(ContentBlock)])
  })
})

const RateLimitLine = z.object({
  type: z.literal('rate_limit_event'),
  session_id: z.string().optional(),
  rate_limit_info: z.object({
    status: z.string(),
    resetsAt: z.number().optional()
  })
})

const Usage = z.object({
  input_tokens: z.number().default(0),
  output_tokens: z.number().default(0),
  cache_read_input_tokens: z.number().default(0),
  cache_creation_input_tokens: z.number().default(0)
})

const ResultLine = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  session_id: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  errors: z.array(z.string()).default([]),
  total_cost_usd: z.number().optional(),
  usage: Usage.optional(),
  num_turns: z.number().optional(),
  duration_ms: z.number().optional(),
  permission_denials: z.array(z.unknown()).default([]),
  api_error_status: z.number().nullable().optional()
})

export function parseStreamLine(line: string): ClaudeEvent[] {
  const trimmed = line.trim()
  if (trimmed === '') return []

  let json: unknown
  try {
    json = JSON.parse(trimmed)
  } catch {
    return [{ type: 'parse-error', line }]
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return [{ type: 'parse-error', line }]
  }

  return (
    parseInit(json) ??
    parseMessage(json) ??
    parseRateLimit(json) ??
    parseResult(json) ?? [{ type: 'other', raw: json as Record<string, unknown> }]
  )
}

function parseInit(json: unknown): ClaudeEvent[] | undefined {
  const parsed = InitLine.safeParse(json)
  if (!parsed.success) return undefined
  const line = parsed.data
  return [
    {
      type: 'init',
      sessionId: line.session_id,
      model: line.model,
      cwd: line.cwd,
      tools: line.tools,
      permissionMode: line.permissionMode
    }
  ]
}

function parseMessage(json: unknown): ClaudeEvent[] | undefined {
  const parsed = MessageLine.safeParse(json)
  if (!parsed.success) return undefined
  const line = parsed.data
  const base = { sessionId: line.session_id, parentToolUseId: line.parent_tool_use_id }
  const blocks =
    typeof line.message.content === 'string'
      ? [{ type: 'text' as const, text: line.message.content }]
      : line.message.content

  if (line.type === 'assistant' && line.error) {
    const text = blocks.map((block) => ('text' in block ? block.text : '')).join('')
    return [{ type: 'assistant-error', sessionId: line.session_id, error: line.error, text }]
  }

  const events: ClaudeEvent[] = []
  for (const block of blocks) {
    if ('text' in block && line.type === 'assistant') {
      events.push({ type: 'text', ...base, text: block.text })
    } else if ('name' in block && 'id' in block) {
      events.push({ type: 'tool-use', ...base, id: block.id, name: block.name, input: block.input })
    } else if ('tool_use_id' in block) {
      events.push({
        type: 'tool-result',
        ...base,
        toolUseId: block.tool_use_id,
        content: toolResultText(block.content),
        isError: block.is_error ?? false
      })
    }
  }
  return events
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : ''
      )
      .join('')
  }
  return content === undefined ? '' : JSON.stringify(content)
}

function parseRateLimit(json: unknown): ClaudeEvent[] | undefined {
  const parsed = RateLimitLine.safeParse(json)
  if (!parsed.success) return undefined
  const info = parsed.data.rate_limit_info
  return [
    {
      type: 'rate-limit',
      sessionId: parsed.data.session_id,
      status: info.status,
      resetsAt: info.resetsAt === undefined ? undefined : epochToDate(info.resetsAt)
    }
  ]
}

function parseResult(json: unknown): ClaudeEvent[] | undefined {
  const parsed = ResultLine.safeParse(json)
  if (!parsed.success) return undefined
  const line = parsed.data
  return [
    {
      type: 'result',
      sessionId: line.session_id,
      subtype: line.subtype,
      isError: line.is_error,
      text: line.result,
      errors: line.errors,
      costUsd: line.total_cost_usd,
      usage: line.usage && {
        inputTokens: line.usage.input_tokens,
        outputTokens: line.usage.output_tokens,
        cacheReadInputTokens: line.usage.cache_read_input_tokens,
        cacheCreationInputTokens: line.usage.cache_creation_input_tokens
      },
      numTurns: line.num_turns,
      durationMs: line.duration_ms,
      permissionDenials: line.permission_denials,
      apiErrorStatus: line.api_error_status
    }
  ]
}

// The docs don't say whether `resetsAt` is in seconds or milliseconds.
export function epochToDate(value: number): Date {
  return new Date(value < 1e12 ? value * 1000 : value)
}
