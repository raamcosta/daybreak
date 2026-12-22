import { parseBranchKey, parseKey, type LinkKind } from '@shared/board'

/** Branches that are a starting point, not a task: they never make a card or join one. */
export const DEFAULT_BRANCHES: readonly string[] = [
  'main',
  'master',
  'develop',
  'development',
  'trunk'
]

export function isDefaultBranch(branch: string): boolean {
  return DEFAULT_BRANCHES.includes(branch)
}

/**
 * Keys that name one piece of work. Two open cards that share one of these
 * are the same work, so they are merged. A herdr pane, a Claude session or a
 * URL can host many tasks over a day, so they only link, never merge.
 */
const IDENTITY_KINDS: readonly LinkKind[] = ['ticket', 'branch', 'pr', 'slack', 'meeting']

/** Strongest first: the first key that finds a card decides which card it is. */
const KIND_ORDER: readonly LinkKind[] = [
  'branch',
  'pr',
  'ticket',
  'slack',
  'meeting',
  'claude-session',
  'herdr-pane',
  'url'
]

export function isIdentityKey(key: string): boolean {
  const parsed = parseKey(key)
  if (!parsed || !IDENTITY_KINDS.includes(parsed.kind)) return false
  const branch = parseBranchKey(key)
  return !branch || !isDefaultBranch(branch.branch)
}

/** Keys without repeats, strongest first; default-branch keys go last. */
export function byStrength(keys: Iterable<string>): string[] {
  const rank = (key: string): number => {
    const parsed = parseKey(key)
    if (!parsed) return KIND_ORDER.length + 1
    const branch = parseBranchKey(key)
    if (branch && isDefaultBranch(branch.branch)) return KIND_ORDER.length
    return KIND_ORDER.indexOf(parsed.kind)
  }
  return [...new Set(keys)].filter((key) => parseKey(key)).sort((a, b) => rank(a) - rank(b))
}

const PR_URL = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/

/** `https://github.com/o/r/pull/12` for any page of that pull request, else null. */
export function prUrlOf(url: string): string | null {
  const match = PR_URL.exec(url)
  return match ? `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}` : null
}

/** `#12` for a pull request URL. */
export function prNumberOf(url: string): string | null {
  const match = PR_URL.exec(url)
  return match ? `#${match[3]}` : null
}

const WORK_HOSTS: readonly RegExp[] = [
  /^github\.com$/,
  /\.atlassian\.net$/,
  /(^|\.)slack\.com$/,
  /^docs\.google\.com$/
]

/** The host name of a URL, or the text itself when it is not a URL. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * What the reasoner may see of a URL: all of it on work sites (GitHub,
 * Atlassian, Slack, Google Docs), only the site name anywhere else.
 */
export function shareableUrl(url: string): string {
  try {
    const host = new URL(url).hostname
    return WORK_HOSTS.some((pattern) => pattern.test(host)) ? url : siteOf(url)
  } catch {
    return siteOf(url)
  }
}

/** A link key as the reasoner may see it: `url:` keys outside work sites are cut to the site. */
export function shareableKey(key: string): string {
  const parsed = parseKey(key)
  if (parsed?.kind === 'url') return `url:${shareableUrl(parsed.value)}`
  return key
}
