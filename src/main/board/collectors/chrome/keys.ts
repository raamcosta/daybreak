import { linkKey, ticketKeysIn } from '@shared/board'

const PR_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/

/** The URL without its `#fragment`, so jumping around one page keeps one key. */
export function withoutFragment(url: string): string {
  const at = url.indexOf('#')
  return at === -1 ? url : url.slice(0, at)
}

/**
 * The pull request a GitHub page belongs to, e.g. the "Files changed" tab of
 * a PR gives `https://github.com/org/repo/pull/12`. null for any other page.
 */
export function pullRequestUrl(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return null
  const match = PR_PATH.exec(parsed.pathname)
  if (!match) return null
  return `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`
}

/** `%2F` and friends become plain text, so a ticket key in a query is found too. */
function decoded(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** The link keys of a tab: its URL, its pull request, and ticket keys in its URL and title. */
export function tabKeys(url: string, title: string): string[] {
  const keys = new Set<string>()
  if (url) keys.add(linkKey.url(withoutFragment(url)))
  const pr = pullRequestUrl(url)
  if (pr) keys.add(linkKey.pr(pr))
  for (const key of ticketKeysIn(decoded(url))) keys.add(key)
  for (const key of ticketKeysIn(title)) keys.add(key)
  return [...keys]
}
