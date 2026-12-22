/**
 * Link keys tie events, spans and cards together. A key is `<kind>:<value>`,
 * e.g. `ticket:ABC-101` or `branch:/Users/me/acme/app@feature/x`. When an
 * event has a key that a card already has, the event belongs to that card.
 */

export const LINK_KINDS = [
  'ticket',
  'branch',
  'pr',
  'slack',
  'claude-session',
  'herdr-pane',
  'url',
  'meeting'
] as const
export type LinkKind = (typeof LINK_KINDS)[number]

export interface ParsedKey {
  kind: LinkKind
  value: string
}

/** Jira-style ticket keys, e.g. `ABC-101`, found anywhere in a text. */
const TICKET_PATTERN = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g

export const linkKey = {
  /** `ABC-101`, upper-cased. */
  ticket: (key: string): string => `ticket:${key.trim().toUpperCase()}`,
  /** The repo's folder and the branch name. */
  branch: (repoPath: string, branch: string): string => `branch:${repoPath}@${branch}`,
  pr: (url: string): string => `pr:${url}`,
  slack: (permalink: string): string => `slack:${permalink}`,
  /** A Claude Code session, by its id. */
  claudeSession: (sessionId: string): string => `claude-session:${sessionId}`,
  herdrPane: (paneId: string): string => `herdr-pane:${paneId}`,
  url: (url: string): string => `url:${url}`,
  /**
   * A meeting on a day, `YYYY-MM-DD`, by its title in any case and spacing:
   * the Teams window and a calendar entry of the same meeting give the same key.
   */
  meeting: (title: string, day: string): string =>
    `meeting:${title.trim().replace(/\s+/g, ' ').toLowerCase()}@${day}`
}

/** null when the text is not a key of a known kind. */
export function parseKey(key: string): ParsedKey | null {
  const at = key.indexOf(':')
  if (at <= 0) return null
  const kind = key.slice(0, at)
  const value = key.slice(at + 1)
  if (!value || !(LINK_KINDS as readonly string[]).includes(kind)) return null
  return { kind: kind as LinkKind, value }
}

/** The repo folder and branch of a `branch:` key; null for any other key. */
export function parseBranchKey(key: string): { repoPath: string; branch: string } | null {
  const parsed = parseKey(key)
  if (parsed?.kind !== 'branch') return null
  // Branch names can't hold '@{', but folders can hold '@', so split at the last one.
  const at = parsed.value.lastIndexOf('@')
  if (at <= 0 || at === parsed.value.length - 1) return null
  return { repoPath: parsed.value.slice(0, at), branch: parsed.value.slice(at + 1) }
}

/**
 * Text that looks like ticket keys (a branch name, a PR title), as `ticket:`
 * keys, without repeats. Inputs send all of them; the engine keeps only those
 * with a known prefix (see `ticketPrefixOf`), so `UTF-8` never links a card.
 */
export function ticketKeysIn(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(TICKET_PATTERN)) found.add(linkKey.ticket(match[1]))
  return [...found]
}

/** `ABC` for `ticket:ABC-101` (or `ABC-101`); null when it is not a ticket key. */
export function ticketPrefixOf(key: string): string | null {
  const value = key.startsWith('ticket:') ? key.slice('ticket:'.length) : key
  const dash = value.lastIndexOf('-')
  return dash > 0 && /^\d+$/.test(value.slice(dash + 1)) ? value.slice(0, dash).toUpperCase() : null
}

/** The title (lower case) and day of a `meeting:` key; null for any other key. */
export function parseMeetingKey(key: string): { title: string; day: string } | null {
  const parsed = parseKey(key)
  if (parsed?.kind !== 'meeting') return null
  // Titles can hold '@', days can't, so split at the last one.
  const at = parsed.value.lastIndexOf('@')
  if (at <= 0) return null
  return { title: parsed.value.slice(0, at), day: parsed.value.slice(at + 1) }
}

const TICKET_ONLY = /^[A-Za-z][A-Za-z0-9]{1,9}-\d{1,6}$/

/**
 * A link key from what I paste: a ticket key, a GitHub PR, a Slack link, any
 * other web link, or a key as the Board writes it. null when it is none of these.
 */
export function keyFromPaste(text: string): string | null {
  const value = text.trim()
  if (!value) return null
  if (TICKET_ONLY.test(value)) return linkKey.ticket(value)
  if (/^https?:\/\//i.test(value)) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      return null
    }
    // A PR's tabs (`/files`, `/changes`) are the same PR as the inputs report it.
    const pr = /^\/[^/]+\/[^/]+\/pull\/\d+/.exec(url.pathname)
    if (url.hostname === 'github.com' && pr) return linkKey.pr(`https://github.com${pr[0]}`)
    if (url.hostname.endsWith('slack.com')) return linkKey.slack(slackThreadUrl(url))
    const ticket = /\/browse\/([A-Z][A-Z0-9]{1,9}-\d{1,6})/.exec(url.pathname)
    if (ticket) return linkKey.ticket(ticket[1])
    return linkKey.url(value)
  }
  return parseKey(value) ? value : null
}

/**
 * A reply's link names its thread in `thread_ts`; the Board keys a thread by its
 * first message, so a link to any reply finds the thread's card.
 */
function slackThreadUrl(url: URL): string {
  const thread = url.searchParams.get('thread_ts')
  const path = /^\d+\.\d+$/.test(thread ?? '')
    ? url.pathname.replace(/\/p\d+$/, `/p${(thread as string).replace('.', '')}`)
    : url.pathname
  return `${url.origin}${path}`
}

/** The link keys of the web links in a text, without repeats. */
export function linkKeysIn(text: string): string[] {
  const keys = [...text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)].map((match) =>
    keyFromPaste(match[0].replace(/[.,;:!?]+$/, ''))
  )
  return [...new Set(keys.filter((key): key is string => key !== null))]
}
