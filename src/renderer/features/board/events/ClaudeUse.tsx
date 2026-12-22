import { useEffect, useState } from 'react'
import { boardDay, dayRange } from '@shared/board'
import type { BoardApi, BoardUsage, ClaudeRunRecord, ClaudeUseTotal } from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'

/** Runs are minutes apart, so a minute is fresh enough. */
const RELOAD_MS = 60_000

const KIND_NAMES: Record<string, string> = {
  slack: 'Slack check',
  jira: 'Jira check',
  reasoner: 'Board decisions',
  ask: 'Ask AI'
}

function kindName(kind: string): string {
  return KIND_NAMES[kind] ?? kind
}

/** Today's and yesterday's use, reloaded every minute while the view is open. */
function useClaudeUse(api: BoardApi): { usage?: BoardUsage; today: string; error?: string } {
  const [state, setState] = useState<{ usage?: BoardUsage; today: string; error?: string }>(() => ({
    today: boardDay(Date.now())
  }))
  useEffect(() => {
    let live = true
    const load = (): void => {
      const today = boardDay(Date.now())
      const yesterday = boardDay(dayRange(today).start - 1)
      api.usage({ from: yesterday, to: today }).then(
        (usage) => {
          if (live) setState({ usage, today })
        },
        (error: unknown) => {
          if (live) setState({ today, error: errorMessage(error) })
        }
      )
    }
    load()
    const timer = setInterval(load, RELOAD_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api])
  return state
}

/** What the Board's own Claude runs used today, per kind, with yesterday to compare. */
export function ClaudeUse({ api }: { api: BoardApi }): React.JSX.Element {
  const { usage, today, error } = useClaudeUse(api)
  if (error) {
    return (
      <p role="alert" className="p-3 text-xs text-error">
        {error}
      </p>
    )
  }
  if (!usage) return <p className="p-3 text-xs text-muted-foreground">Loading…</p>

  const todays = usage.totals.filter((total) => total.day === today)
  const yesterdays = usage.totals.filter((total) => total.day !== today)
  const yesterday = sum(yesterdays)

  return (
    <section aria-label="AI use" className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-xs">
      <p className="mb-2 text-muted-foreground">
        Every time the Board runs the AI: the Slack and Jira checks, and the Board&apos;s decisions.
        The cost is what the same use would cost on the API. On a subscription you don&apos;t pay
        it; it shows how fast the Board uses your limits.
      </p>
      <table className="w-full tabular-nums">
        <thead className="text-left text-2xs text-muted-foreground">
          <tr>
            <th className="py-1 font-medium">Today</th>
            <th className="py-1 text-right font-medium">Runs</th>
            <th className="py-1 text-right font-medium">Tokens</th>
            <th className="py-1 text-right font-medium">≈ Cost</th>
          </tr>
        </thead>
        <tbody>
          {todays.map((total) => (
            <tr key={total.kind} className="border-t border-border/60">
              <td className="py-1">{kindName(total.kind)}</td>
              <td className="py-1 text-right">{total.runs}</td>
              <td className="py-1 text-right" title={tokenParts(total)}>
                {tokens(allTokens(total))}
              </td>
              <td className="py-1 text-right">{dollars(total.costUsd)}</td>
            </tr>
          ))}
          {todays.length === 0 ? (
            <tr>
              <td colSpan={4} className="py-2 text-muted-foreground">
                No AI runs yet today.
              </td>
            </tr>
          ) : (
            <tr className="border-t font-medium">
              <td className="py-1">All</td>
              <td className="py-1 text-right">{sum(todays).runs}</td>
              <td className="py-1 text-right">{tokens(allTokens(sum(todays)))}</td>
              <td className="py-1 text-right">{dollars(sum(todays).costUsd)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="mt-2 text-muted-foreground">
        Yesterday:{' '}
        {yesterday.runs === 0
          ? 'no runs recorded'
          : `${yesterday.runs} runs · ${tokens(allTokens(yesterday))} tokens · ≈ ${dollars(yesterday.costUsd)}`}
      </p>
      {usage.runs.length > 0 && (
        <>
          <h2 className="mt-3 mb-1 text-2xs font-medium text-muted-foreground">Last runs</h2>
          <ol aria-label="AI runs">
            {usage.runs.slice(0, 50).map((run, index) => (
              <RunRow key={`${run.at}-${index}`} run={run} />
            ))}
          </ol>
        </>
      )}
    </section>
  )
}

function RunRow({ run }: { run: ClaudeRunRecord }): React.JSX.Element {
  return (
    <li className="flex gap-2 border-b border-border/60 py-0.5 tabular-nums">
      <time className="shrink-0 font-mono text-2xs text-muted-foreground">
        {new Date(run.at).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        })}
      </time>
      <span className="min-w-0 flex-1 truncate">
        {kindName(run.kind)} · {run.model}
        {run.status !== 'ok' && <span className="text-muted-foreground"> · {run.status}</span>}
      </span>
      <span className="text-muted-foreground">
        {run.durationMs !== null ? `${Math.round(run.durationMs / 1000)} s · ` : ''}
        {tokens(allTokens(run))} · {run.costUsd === null ? '–' : dollars(run.costUsd)}
      </span>
    </li>
  )
}

type Counts = Pick<
  ClaudeUseTotal,
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
>

function sum(totals: ClaudeUseTotal[]): ClaudeUseTotal {
  return totals.reduce(
    (all, each) => ({
      ...all,
      runs: all.runs + each.runs,
      inputTokens: all.inputTokens + each.inputTokens,
      outputTokens: all.outputTokens + each.outputTokens,
      cacheReadTokens: all.cacheReadTokens + each.cacheReadTokens,
      cacheWriteTokens: all.cacheWriteTokens + each.cacheWriteTokens,
      costUsd: all.costUsd + each.costUsd
    }),
    {
      day: '',
      kind: '',
      runs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0
    }
  )
}

function allTokens(counts: Counts): number {
  return counts.inputTokens + counts.outputTokens + counts.cacheReadTokens + counts.cacheWriteTokens
}

function tokenParts(counts: Counts): string {
  return [
    `${tokens(counts.inputTokens)} in`,
    `${tokens(counts.outputTokens)} out`,
    `${tokens(counts.cacheReadTokens)} read from cache`,
    `${tokens(counts.cacheWriteTokens)} written to cache`
  ].join(' · ')
}

function tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`
  return String(count)
}

function dollars(usd: number): string {
  return `$${usd.toFixed(2)}`
}
