import { z } from 'zod'
import {
  GitBranch,
  HerdrAgentStatus,
  HerdrFocus,
  JiraIssue,
  ticketKeysIn,
  ticketPrefixOf,
  type BoardEvent,
  type BoardSettings
} from '@shared/board'
import type { BoardStore } from '../store'
import { payloadOf } from './context'

/** The `getMeta` key for the prefixes learned from Jira and my branches. */
export const TICKET_PREFIXES_KEY = 'ticketPrefixes'
const Learned = z.array(z.string())

/** Finds ticket keys in a text, keeping only known ones. */
export interface TicketKeys {
  keysIn(text: string): string[]
}

/**
 * Which text is a ticket key: `ABC-101` is, `UTF-8` and `COVID-19` are not.
 * A key counts when its prefix is in `ticketPrefixes`, or was learned from a
 * Jira issue or a branch I work on (kept across restarts). Inputs send every
 * key that looks like a ticket; the engine filters them here, in one place.
 */
export class TicketPrefixes implements TicketKeys {
  private readonly learned: Set<string>

  constructor(
    private readonly store: BoardStore,
    private readonly settings: () => BoardSettings
  ) {
    this.learned = new Set(store.getMeta(TICKET_PREFIXES_KEY, Learned) ?? [])
  }

  /** Learns from a Jira issue key, or the branch in a git or herdr event. */
  learnFrom(event: BoardEvent): void {
    const texts: string[] = []
    const issue = event.source === 'jira' ? payloadOf(JiraIssue, event) : null
    if (issue) texts.push(issue.key)
    const git = event.source === 'git' ? payloadOf(GitBranch, event) : null
    if (git) texts.push(git.branch)
    if (event.source === 'herdr' && (event.kind === 'focus' || event.kind === 'agent-status')) {
      const pane = payloadOf(event.kind === 'focus' ? HerdrFocus : HerdrAgentStatus, event)
      if (pane?.branch) texts.push(pane.branch)
    }
    const fresh = texts
      .flatMap((text) => ticketKeysIn(text))
      .map(ticketPrefixOf)
      .filter((prefix): prefix is string => !!prefix && !this.learned.has(prefix))
    if (fresh.length === 0) return
    for (const prefix of fresh) this.learned.add(prefix)
    this.store.setMeta(TICKET_PREFIXES_KEY, [...this.learned].sort())
  }

  keysIn(text: string): string[] {
    return this.keep(ticketKeysIn(text))
  }

  /** Drops ticket keys with an unknown prefix; other keys stay. */
  keep(keys: string[]): string[] {
    const known = new Set([
      ...this.learned,
      ...this.settings().ticketPrefixes.map((prefix) => prefix.toUpperCase())
    ])
    return keys.filter((key) => {
      if (!key.startsWith('ticket:')) return true
      const prefix = ticketPrefixOf(key)
      return !!prefix && known.has(prefix)
    })
  }
}
