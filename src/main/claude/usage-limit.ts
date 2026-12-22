import { epochToDate, type ClaudeEvent } from './events'

/**
 * HEURISTIC. The CLI has no single documented "usage limit reached" signal
 * for subscription logins, so we combine the hints we know of:
 * - a `rate_limit_event` with status `rejected`,
 * - an assistant message with error `rate_limit`,
 * - limit wording in the final result text or stderr
 *   (e.g. "Claude AI usage limit reached|1762390800", "You've hit your limit").
 * Expect false negatives when the CLI changes its wording.
 */
export interface UsageLimit {
  /** When the limit resets, if the output said so. */
  resetsAt?: Date
  /** What made us think so, for logs and the UI. */
  evidence: string
}

const LIMIT_TEXT = /usage limit|hit your (usage )?limit|limit reached|rate[ _-]?limit/i
const EPOCH_AFTER_PIPE = /limit reached\|(\d{10,13})/i

export function detectUsageLimit(events: ClaudeEvent[], stderr: string): UsageLimit | undefined {
  let resetsAt: Date | undefined
  let evidence: string | undefined

  for (const event of events) {
    if (event.type === 'rate-limit') {
      if (event.status === 'rejected') {
        evidence ??= 'rate_limit_event rejected'
        resetsAt = event.resetsAt ?? resetsAt
      }
    } else if (event.type === 'assistant-error' && event.error === 'rate_limit') {
      evidence ??= `assistant error rate_limit: ${event.text}`
    } else if (event.type === 'result' && event.isError) {
      const text = [event.text ?? '', ...event.errors].join('\n')
      if (LIMIT_TEXT.test(text)) evidence ??= `result: ${text}`
      resetsAt ??= epochFromText(text)
    }
  }

  if (!evidence && LIMIT_TEXT.test(stderr)) evidence = `stderr: ${stderr.trim()}`
  if (!evidence) return undefined
  return { resetsAt: resetsAt ?? epochFromText(stderr), evidence }
}

function epochFromText(text: string): Date | undefined {
  const match = EPOCH_AFTER_PIPE.exec(text)
  return match ? epochToDate(Number(match[1])) : undefined
}
