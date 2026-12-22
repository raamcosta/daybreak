import { parseMeetingKey, type Card } from '@shared/board'

export const TEAMS_BUNDLE_IDS: readonly string[] = ['com.microsoft.teams2', 'com.microsoft.teams']

/**
 * Teams names its main window after the view on screen. A meeting or call
 * has a window of its own, named after the meeting.
 */
const TEAMS_VIEWS: readonly string[] = [
  'microsoft teams',
  'activity',
  'chat',
  'teams',
  'calendar',
  'calls',
  'files',
  'apps',
  'onedrive',
  'copilot',
  'communities',
  'people',
  'planner',
  'approvals',
  'shifts',
  'assignments',
  'notifications',
  'search',
  'settings',
  'help'
]

const TEAMS_SUFFIX = / \| Microsoft Teams$/

/**
 * The meeting a Teams window is for, or null when it is another view. Views
 * name themselves like "Chat | Alice | Microsoft Teams" and the lobby is
 * "Meeting join | Microsoft Teams meeting", so a title still holding " | "
 * after the app's name is cut is never a meeting.
 */
export function meetingTitle(bundleId: string, title: string | null): string | null {
  if (!title || !TEAMS_BUNDLE_IDS.includes(bundleId)) return null
  const name = title.replace(TEAMS_SUFFIX, '').trim()
  if (!name || name.includes(' | ')) return null
  return TEAMS_VIEWS.includes(name.toLowerCase()) ? null : name
}

export function isMeetingCard(card: Card): boolean {
  return card.links.some(isMeetingKey) && !card.links.some(isWorkKey)
}

export function isMeetingKey(key: string): boolean {
  return key.startsWith('meeting:')
}

// A work card that was talked about in a meeting is still work: leaving the meeting doesn't finish it.
const WORK_KEYS = ['pr:', 'ticket:', 'branch:', 'claude-session:']

/** A key that makes a card work, not a meeting. */
export function isWorkKey(key: string): boolean {
  return WORK_KEYS.some((prefix) => key.startsWith(prefix))
}

/**
 * The keys Claude may give a card: a meeting key only goes on the meeting's
 * own card, one with no other keys, so its time stays meeting time and its
 * rules never finish other work.
 */
export function keysForCard(existing: readonly string[], keys: string[]): string[] {
  const all = [...existing, ...keys]
  if (!all.every(isMeetingKey)) return keys.filter((key) => !isMeetingKey(key))
  // One card is one meeting on one day: a weekly meeting gets a new card each week.
  const own = existing.find(isMeetingKey) ?? keys.find(isMeetingKey)
  return keys.filter((key) => key === own)
}

/** The day of the card's meeting, `YYYY-MM-DD`, or null when it is no meeting. */
export function meetingDay(card: Card): string | null {
  let latest: string | null = null
  for (const key of card.links) {
    const day = parseMeetingKey(key)?.day
    if (day && (!latest || day > latest)) latest = day
  }
  return latest
}
