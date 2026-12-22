import {
  isWorkContext,
  type BoardSnapshot,
  type CardLabel,
  type LabelTime,
  type LabelTimeKey,
  type Span
} from '@shared/board'

export const PRIVATE_APP = 'Private'
const UNKNOWN_APP = 'Other'
/** Time in a calendar meeting with no input, which no app had. */
export const MEETING_APP = 'Meeting'

export interface DaySummary {
  timeByCard: BoardSnapshot['timeByCard']
  timeByApp: BoardSnapshot['timeByApp']
}

/**
 * Time per card and per app within `[start, end)`. Open spans run up to
 * `now`. Only my time (`me`, and `private` per app) counts; agent time is
 * counted apart, and away or paused time not at all.
 */
export function summarize(spans: Span[], start: number, end: number, now: number): DaySummary {
  const byCard = new Map<string | null, { ms: number; agentMs: number }>()
  const byApp = new Map<string, number>()
  for (const span of spans) {
    const ms = Math.max(0, Math.min(span.end ?? now, end, now) - Math.max(span.start, start))
    if (ms === 0) continue
    if (span.kind === 'me' || span.kind === 'agent') {
      const entry = byCard.get(span.cardId) ?? { ms: 0, agentMs: 0 }
      if (span.kind === 'me') entry.ms += ms
      else entry.agentMs += ms
      byCard.set(span.cardId, entry)
    }
    if (span.kind === 'me' || span.kind === 'private') {
      const app =
        span.kind === 'private'
          ? PRIVATE_APP
          : (span.context?.app?.name ?? (span.context?.meeting ? MEETING_APP : UNKNOWN_APP))
      byApp.set(app, (byApp.get(app) ?? 0) + ms)
    }
  }
  return {
    timeByCard: [...byCard]
      .map(([cardId, time]) => ({ cardId, ...time }))
      .sort((a, b) => b.ms + b.agentMs - (a.ms + a.agentMs)),
    timeByApp: [...byApp].map(([app, ms]) => ({ app, ms })).sort((a, b) => b.ms - a.ms)
  }
}

/**
 * My time per card label within `[start, end)`. `labelOf` answers undefined
 * for a card that no longer exists: that time counts as not linked. Time not
 * linked in one of `workApps` is work, not linked.
 */
export function timeByLabel(
  spans: Span[],
  start: number,
  end: number,
  now: number,
  labelOf: (cardId: string) => CardLabel | null | undefined,
  workApps: readonly string[]
): LabelTime[] {
  const byLabel = new Map<LabelTimeKey, number>()
  for (const span of spans) {
    if (span.kind !== 'me') continue
    const ms = Math.max(0, Math.min(span.end ?? now, end, now) - Math.max(span.start, start))
    if (ms === 0) continue
    const label = span.cardId ? labelOf(span.cardId) : undefined
    const key: LabelTimeKey =
      label !== undefined
        ? (label ?? 'unlabelled')
        : isWorkContext(span.context, workApps)
          ? 'work-no-card'
          : 'no-card'
    byLabel.set(key, (byLabel.get(key) ?? 0) + ms)
  }
  return [...byLabel].map(([label, ms]) => ({ label, ms })).sort((a, b) => b.ms - a.ms)
}
