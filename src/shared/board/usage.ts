/** What a Board run of `claude -p` was for: an input's poll ("slack", "jira") or "reasoner". */
export type ClaudeRunKind = string

export type ClaudeRunStatus = 'ok' | 'failed' | 'skipped'

/** One Board run of `claude -p`: what it was for and what it used. */
export interface ClaudeRunRecord {
  at: number
  kind: ClaudeRunKind
  model: string
  durationMs: number | null
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** What the same use would cost on the API, as Claude reports it. null: not reported. */
  costUsd: number | null
  status: ClaudeRunStatus
}

/** All runs of one kind on one day. */
export interface ClaudeUseTotal {
  day: string
  kind: ClaudeRunKind
  runs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

export interface BoardUsage {
  /** Per day and kind, oldest day first. */
  totals: ClaudeUseTotal[]
  /** The last day's runs, newest first. */
  runs: ClaudeRunRecord[]
}
