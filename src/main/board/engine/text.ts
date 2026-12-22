import { ticketKeysIn } from '@shared/board'

/** `14:20`, in local time. */
export function clockTime(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `45 s`, `2 min`, `1 h 5 min`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** Cuts a text to `max` characters on one line, with an ellipsis when cut. */
export function shorten(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`
}

/** The last part of a folder path, e.g. `daybreak`. */
export function folderName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path
}

/**
 * A card title made from a branch name: `fix/ABC-101-sync-timeout` becomes
 * `ABC-101 Sync timeout`, and `fix/hide-popup-render-window` becomes
 * `Hide popup render window`.
 */
export function titleFromBranch(branch: string): string {
  const last = branch.split('/').pop() || branch
  const ticket = ticketKeysIn(last)[0]?.slice('ticket:'.length)
  const rest = (ticket ? last.replace(new RegExp(ticket, 'i'), ' ') : last)
    .replace(/[-_.]+/g, ' ')
    .trim()
  const words = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : ''
  return [ticket, words].filter(Boolean).join(' ') || branch
}

/** A GitHub page title without the ` · Pull Request #12 · owner/repo` tail. */
/** The author's login in a GitHub pull request page title ("… by alice · Pull Request #12 · …"), or null. */
export function authorOfPrPage(title: string): string | null {
  return /\s+by\s+(\S+)\s+·\s+Pull Request #\d+/.exec(title)?.[1] ?? null
}

export function titleFromPrPage(title: string): string {
  return title
    .replace(/\s+by\s+\S+\s+·\s+Pull Request #\d+.*$/, '')
    .replace(/\s+·\s+Pull Request #\d+.*$/, '')
    .trim()
}
