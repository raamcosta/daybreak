import { mkdir } from 'node:fs/promises'
import type { z } from 'zod'
import type { ClaudeRunRecord, ClaudeRunStatus } from '@shared/board'
import {
  guardSettings,
  startClaudeRun,
  type ClaudeRun,
  type ClaudeRunOptions,
  type ClaudeRunOutcome
} from '../../../claude'
import type { Clock, Logger } from '../../types'
import type { PollHost } from './host'
import { PollSkipped } from './poller'

/** The model every Claude-based poll uses: they only search and copy fields. */
export const POLL_MODEL = 'haiku'
/** A poll that takes longer is cancelled; the next interval tries again. */
export const POLL_TIMEOUT_MS = 5 * 60 * 1000

export interface ClaudePollRequest<S extends z.ZodTypeAny> {
  /** What the run is for, e.g. "slack", in the stored use. */
  kind: string
  prompt: string
  /** The only tools the run may use, besides ToolSearch. */
  tools: string[]
  /** The shape of the JSON answer. */
  schema: S
  /** Where the run starts: an empty folder, so no project's CLAUDE.md is read. */
  cwd: string
}

export interface ClaudePollAnswer<T> {
  data: T
  durationMs: number | null
  tokens: number | null
}

export interface ClaudePollDeps {
  /** Unset (browser mode): the poll is skipped. */
  host?: PollHost
  clock: Clock
  /** Aborting it cancels the run (the input stopped). */
  signal: AbortSignal
  /** Unset: the real runner. */
  start?: (options: ClaudeRunOptions) => ClaudeRun
  /** Unset: no line per run. */
  log?: Logger
}

/**
 * One read-only `claude -p` run with Haiku in the shared poll slot. Only
 * ToolSearch and the given tools are allowed (the guard hook blocks the rest),
 * no built-in tool but ToolSearch is loaded, and the run is not saved as a
 * session. Its JSON answer is checked against the schema.
 */
export async function runClaudePoll<S extends z.ZodTypeAny>(
  deps: ClaudePollDeps,
  request: ClaudePollRequest<S>
): Promise<ClaudePollAnswer<z.infer<S>>> {
  const shared = deps.host
  const host = shared?.connected()
  if (!shared || !host) throw new PollSkipped('Needs the app (not in browser mode)')
  const { signal } = deps
  return shared.slot.run(async () => {
    if (signal.aborted) throw new PollSkipped('Stopped')
    const environment = await host.environment()
    if (signal.aborted) throw new PollSkipped('Stopped')
    await mkdir(request.cwd, { recursive: true })
    const tools = ['ToolSearch', ...request.tools]
    const start = deps.start ?? startClaudeRun
    const run = start({
      prompt: request.prompt,
      cwd: request.cwd,
      binary: environment.binary,
      env: environment.env,
      model: POLL_MODEL,
      permissionMode: 'dontAsk',
      allowedTools: tools,
      tools: ['ToolSearch'],
      noSessionPersistence: true,
      settings: guardSettings(host.guard, tools)
    })
    const timer = deps.clock.setTimeout(() => run.cancel(), POLL_TIMEOUT_MS)
    const cancel = (): void => run.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    const startedAt = deps.clock.now()
    const outcome = await run.done.finally(() => {
      deps.clock.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    })
    const report = (status: ClaudeRunStatus): void => {
      const record = runRecord(request.kind, POLL_MODEL, startedAt, outcome, status)
      shared.recordRun(record)
      deps.log?.info(`Claude ${request.kind} run: ${status} (${recordDetail(record)})`)
    }
    if (signal.aborted) {
      report('skipped')
      throw new PollSkipped('Stopped')
    }

    if (outcome.status === 'usage-limit') {
      report('skipped')
      shared.slot.limitHit(outcome.usageLimit?.resetsAt?.getTime())
      throw new PollSkipped('Usage limit hit, checks again later')
    }
    if (outcome.status !== 'success') report('failed')
    if (outcome.status === 'cancelled') {
      throw new Error(`Took over ${POLL_TIMEOUT_MS / 60_000} min, so it was stopped`)
    }
    if (outcome.status === 'error') throw new Error(short(outcome.error ?? 'claude failed'))

    let json: unknown
    try {
      json = jsonIn(outcome.text ?? '')
    } catch (error) {
      report('failed')
      throw error
    }
    const parsed = request.schema.safeParse(json)
    if (!parsed.success) {
      report('failed')
      throw new Error(`The answer was not in the expected shape: ${short(parsed.error.message)}`)
    }
    report('ok')
    const usage = outcome.result?.usage
    return {
      data: parsed.data,
      durationMs: outcome.result?.durationMs ?? null,
      tokens: usage
        ? usage.inputTokens +
          usage.outputTokens +
          usage.cacheReadInputTokens +
          usage.cacheCreationInputTokens
        : null
    }
  })
}

/** What one run used, from its result event (zeros when it reported none). */
export function runRecord(
  kind: string,
  model: string,
  at: number,
  outcome: ClaudeRunOutcome,
  status: ClaudeRunStatus
): ClaudeRunRecord {
  const result = outcome.result
  const usage = result?.usage
  return {
    at,
    kind,
    model,
    durationMs: result?.durationMs ?? null,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheReadTokens: usage?.cacheReadInputTokens ?? 0,
    cacheWriteTokens: usage?.cacheCreationInputTokens ?? 0,
    costUsd: result?.costUsd ?? null,
    status
  }
}

/** "18 s · 12k tokens · $0.012", for the log. */
export function recordDetail(record: ClaudeRunRecord): string {
  const tokens =
    record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens
  const parts = [runDetail({ durationMs: record.durationMs, tokens: tokens > 0 ? tokens : null })]
  if (record.costUsd !== null) parts.push(`$${record.costUsd.toFixed(3)}`)
  return parts.filter(Boolean).join(' · ') || 'no use reported'
}

/** "18 s · 12k tokens", for the sidebar. */
export function runDetail(answer: { durationMs: number | null; tokens: number | null }): string {
  const parts: string[] = []
  if (answer.durationMs !== null) parts.push(`${Math.round(answer.durationMs / 1000)} s`)
  if (answer.tokens !== null) parts.push(`${Math.round(answer.tokens / 1000)}k tokens`)
  return parts.join(' · ')
}

/** The JSON object in the answer, even when the model wrapped it in a code fence or a sentence. */
export function jsonIn(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end < start) throw new Error('The answer had no JSON')
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new Error('The answer had broken JSON')
  }
}

function short(text: string): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/** Every full tool name: each tool under each prefix. A prefix with no server behind it is harmless. */
export function toolNames(prefixes: readonly string[], tools: readonly string[]): string[] {
  return prefixes.flatMap((prefix) => tools.map((tool) => prefix + tool))
}
