import { SlackMessage, type BoardEvent } from '@shared/board'
import type { BoardStore } from '../store'
import { payloadOf } from './context'

/** How far back to look for my own messages in a DM. */
const DM_LOOKBACK = 200
const SLACK_PREFIX = 'slack:'

/** A DM with just one other person: a reply there needs no thread to answer. */
function oneToOne(message: SlackMessage): boolean {
  return message.isDm && message.isGroupDm === false && !message.isSelfNote
}

/**
 * Did I write after this message, in its thread or (for a DM with just one
 * other person) anywhere in that DM? Only a fact for the reasoner: a reply of
 * mine may or may not settle what was asked.
 */
export function iWroteAfter(store: BoardStore, event: BoardEvent, message: SlackMessage): boolean {
  if (message.authorIsMe) return false
  const later = (other: BoardEvent): boolean => {
    const said = payloadOf(SlackMessage, other)
    return !!said?.authorIsMe && !said.isSelfNote && other.ts > event.ts
  }
  const thread = event.keys.filter((key) => key.startsWith(SLACK_PREFIX))
  if (thread.some((key) => store.eventsWithKey(key).some(later))) return true
  if (!oneToOne(message)) return false
  return store
    .eventsWithField('slack', 'message', 'channelId', message.channelId, DM_LOOKBACK)
    .some(later)
}

/** The last messages of an ask's threads, oldest first, so the reasoner can see if it is settled. */
export function askThread(
  store: BoardStore,
  links: string[],
  limit: number
): { at: number; message: SlackMessage }[] {
  const seen = new Set<string>()
  return links
    .filter((key) => key.startsWith(SLACK_PREFIX))
    .flatMap((key) => store.eventsWithKey(key))
    .filter((event) => event.source === 'slack' && !seen.has(event.id) && seen.add(event.id))
    .flatMap((event) => {
      const message = payloadOf(SlackMessage, event)
      return message && !message.isSelfNote ? [{ at: event.ts, message }] : []
    })
    .sort((a, b) => a.at - b.at)
    .slice(-limit)
}
