import type { BuilderEvent, DefinitionChange, ValidationProblem } from '@shared/builder'

export interface ToolCall {
  id: string
  name: string
  detail: string
  status: 'running' | 'done' | 'error'
}

export type AssistantPart = { type: 'text'; text: string } | { type: 'tools'; tools: ToolCall[] }

export type ChatMessage =
  | { kind: 'user'; id: string; text: string }
  | {
      kind: 'assistant'
      id: string
      parts: AssistantPart[]
      status: 'streaming' | 'done' | 'error' | 'cancelled'
      error?: string
    }
  | { kind: 'validation'; id: string; changes: DefinitionChange[]; problems: ValidationProblem[] }
  | { kind: 'notice'; id: string; level: 'info' | 'error'; text: string }
  | { kind: 'saved'; id: string; committed: boolean; message: string }

export interface ChatState {
  messages: ChatMessage[]
  /** The builder is answering. */
  busy: boolean
  claudeSessionId?: string
  /** Unsaved changes from the latest check, and whether they have problems. */
  changes: DefinitionChange[]
  problems: ValidationProblem[]
}

export const emptyChat: ChatState = {
  messages: [],
  busy: false,
  changes: [],
  problems: []
}

export function reduceChat(state: ChatState, event: BuilderEvent): ChatState {
  const id = String(state.messages.length)
  const push = (message: ChatMessage, patch: Partial<ChatState> = {}): ChatState => ({
    ...state,
    ...patch,
    messages: [...state.messages, message]
  })

  switch (event.type) {
    case 'user':
      return push({ kind: 'user', id, text: event.text })
    case 'turn-start':
      return push({ kind: 'assistant', id, parts: [], status: 'streaming' }, { busy: true })
    case 'text':
      return updateAssistant(state, (parts) => [...parts, { type: 'text', text: event.text }])
    case 'tool':
      return updateAssistant(state, (parts) => {
        const tool: ToolCall = { ...event, status: 'running' }
        const last = parts.at(-1)
        return last?.type === 'tools'
          ? [...parts.slice(0, -1), { type: 'tools', tools: [...last.tools, tool] }]
          : [...parts, { type: 'tools', tools: [tool] }]
      })
    case 'tool-result':
      return updateAssistant(state, (parts) =>
        parts.map((part) =>
          part.type === 'tools'
            ? {
                ...part,
                tools: part.tools.map((t) =>
                  t.id === event.id ? { ...t, status: event.isError ? 'error' : 'done' } : t
                )
              }
            : part
        )
      )
    case 'turn-end': {
      const status =
        event.status === 'success' ? 'done' : event.status === 'cancelled' ? 'cancelled' : 'error'
      const ended = updateAssistant(state, (parts) => parts, {
        status,
        error: event.status === 'success' ? undefined : (event.error ?? event.status)
      })
      return {
        ...ended,
        busy: false,
        claudeSessionId: event.claudeSessionId ?? state.claudeSessionId
      }
    }
    case 'validation':
      return push(
        { kind: 'validation', id, changes: event.changes, problems: event.problems },
        { changes: event.changes, problems: event.problems }
      )
    case 'saved':
      return push(
        { kind: 'saved', id, committed: event.committed, message: event.message },
        event.committed ? { changes: [], problems: [] } : {}
      )
    case 'notice':
      return push({ kind: 'notice', id, level: event.level, text: event.text })
  }
}

function updateAssistant(
  state: ChatState,
  update: (parts: AssistantPart[]) => AssistantPart[],
  patch: { status?: 'done' | 'error' | 'cancelled'; error?: string } = {}
): ChatState {
  const index = state.messages.findLastIndex((m) => m.kind === 'assistant')
  if (index === -1) return state
  const current = state.messages[index] as ChatMessage & { kind: 'assistant' }
  const messages = [...state.messages]
  messages[index] = { ...current, ...patch, parts: update(current.parts) }
  return { ...state, messages }
}

/**
 * The assistant's text with every single line break kept (as in a chat),
 * so a "Recommended:" line stays under its question.
 */
export function visibleText(text: string): string {
  let inFence = false
  return text
    .trimEnd()
    .split('\n')
    .map((line, index, lines) => {
      if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
      const next = lines[index + 1]
      const breaks = !inFence && line.trim() !== '' && next !== undefined && next.trim() !== ''
      return breaks && !/^\s*(```|~~~)/.test(next) ? `${line}  ` : line
    })
    .join('\n')
}
