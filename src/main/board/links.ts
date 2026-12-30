import {
  ClaudeSession,
  GithubPr,
  HerdrAgentStatus,
  HerdrFocus,
  JiraIssue,
  SlackMessage,
  paneHost,
  parseKey,
  type BoardEvent,
  type Card,
  type EventSource,
  type HerdrPaneInfo,
  type LinkInfo,
  type PaneHost
} from '@shared/board'
import type { BoardStore } from './store'

/**
 * What the inputs last said about each link key of these cards: the PR's
 * state, the Jira status, the herdr tab's name and agent, the latest Slack
 * message. A ticket Jira hasn't reported on yet still gets its address, on
 * the Jira site seen in other tickets. Other keys nothing reported on are
 * left out. `kept` says whether Claude Code still keeps a session, so a
 * closed one can be resumed; unset: none can.
 */
export function linkInfos(
  store: BoardStore,
  cards: Card[],
  panes: HerdrPaneInfo[] = [],
  kept?: (sessionId: string) => boolean
): LinkInfo[] {
  const keys = new Set(cards.flatMap((card) => card.links))
  const infos: LinkInfo[] = []
  let jiraSite: string | null | undefined
  for (const key of keys) {
    const parsed = parseKey(key)
    const from = reportedBy(parsed?.kind)
    const event = from ? store.latestEventWithKey(key, from) : null
    const open = paneOf(key, panes, parsed?.kind === 'claude-session' ? hostOf(event) : null)
    const found = event ? linkInfo(key, [event]) : null
    const resumable =
      !open && parsed?.kind === 'claude-session' && !!kept && found !== null && kept(parsed.value)
    const info = open
      ? { ...(found ?? emptyInfo(key)), pane: paneShown(open) }
      : found && { ...found, resumable }
    if (info) {
      infos.push(info)
    } else if (parsed?.kind === 'ticket') {
      jiraSite ??= jiraSiteOf(store)
      if (jiraSite) infos.push(ticketAddress(key, `${jiraSite}/browse/${parsed.value}`))
    }
  }
  return infos
}

/** The origin of the Jira site, from the newest ticket Jira reported; null when none. */
function jiraSiteOf(store: BoardStore): string | null {
  const event = store.latestEvent('jira', 'issue', 0)
  const issue = event ? JiraIssue.safeParse(event.payload) : null
  if (!issue?.success) return null
  try {
    return new URL(issue.data.url).origin
  } catch {
    return null
  }
}

function ticketAddress(key: string, url: string): LinkInfo {
  return { ...emptyInfo(key), url }
}

function emptyInfo(key: string): LinkInfo {
  return {
    key,
    title: null,
    url: null,
    state: null,
    tone: 'neutral',
    quote: null,
    pane: null,
    resumable: false
  }
}

/**
 * A past day's links, with the herdr part as it is now: a saved board says
 * where a session was open then, but a click opens or resumes it as it is now.
 * The same array when nothing differs, so a kept past day stays the same.
 */
export function withHerdrNow(
  links: LinkInfo[],
  cards: Card[],
  panes: HerdrPaneInfo[],
  kept?: (sessionId: string) => boolean
): LinkInfo[] {
  const known = new Map(links.map((info) => [info.key, info]))
  let changed = false
  for (const key of new Set(cards.flatMap((card) => card.links))) {
    const parsed = parseKey(key)
    if (parsed?.kind !== 'claude-session' && parsed?.kind !== 'herdr-pane') continue
    const open = paneOf(key, panes)
    const resumable = !open && parsed.kind === 'claude-session' && !!kept?.(parsed.value)
    const info = known.get(key)
    const pane = open ? paneShown(open) : null
    if (!info && !open && !resumable) continue
    if (
      info &&
      info.resumable === resumable &&
      JSON.stringify(info.pane) === JSON.stringify(pane)
    ) {
      continue
    }
    known.set(key, { ...(info ?? emptyInfo(key)), pane, resumable })
    changed = true
  }
  return changed ? [...known.values()] : links
}

/**
 * The open pane a Claude session runs in, or the pane a herdr key names. A
 * session open in both herdr and T3 Code (parked in one, going in the other)
 * gets the pane in `prefer`, the app it last ran in.
 */
export function paneOf(
  key: string,
  panes: HerdrPaneInfo[],
  prefer: PaneHost | null = null
): HerdrPaneInfo | null {
  const parsed = parseKey(key)
  if (parsed?.kind === 'claude-session') {
    const open = panes.filter((pane) => pane.agentSessionId === parsed.value)
    return open.find((pane) => paneHost(pane.paneId) === prefer) ?? open[0] ?? null
  }
  if (parsed?.kind === 'herdr-pane')
    return panes.find((pane) => pane.paneId === parsed.value) ?? null
  return null
}

/** The app a Claude session last ran in, from its newest summary; null when it doesn't say. */
export function hostOf(event: BoardEvent | null): PaneHost | null {
  const session = event ? ClaudeSession.safeParse(event.payload) : null
  if (!session?.success || !session.data.entrypoint) return null
  return session.data.entrypoint === T3_ENTRYPOINT ? 't3' : 'herdr'
}

/** What a T3 Code session's transcript says it runs in. */
const T3_ENTRYPOINT = 't3-code'

function paneShown(pane: HerdrPaneInfo): NonNullable<LinkInfo['pane']> {
  return {
    workspaceId: pane.workspaceId,
    tabId: pane.tabId,
    tab: pane.tabLabel ?? null,
    name: pane.paneLabel?.trim() || null,
    status: pane.agent && pane.agentStatus !== 'unknown' ? pane.agentStatus : null
  }
}

/** The input events that say something about this kind of key; null: none do. */
function reportedBy(
  kind: string | undefined
): { source: EventSource; kinds: readonly string[] } | null {
  switch (kind) {
    case 'pr':
      return { source: 'github', kinds: ['pr'] }
    case 'ticket':
      return { source: 'jira', kinds: ['issue'] }
    case 'herdr-pane':
      return { source: 'herdr', kinds: ['agent-status', 'focus'] }
    case 'slack':
      return { source: 'slack', kinds: ['message'] }
    case 'claude-session':
      return { source: 'claude', kinds: ['session'] }
    default:
      return null
  }
}

/** From the newest event that says something about this kind of key. */
export function linkInfo(key: string, events: BoardEvent[]): LinkInfo | null {
  const kind = parseKey(key)?.kind
  for (const event of [...events].reverse()) {
    const info = fromEvent(key, kind, event)
    if (info) return info
  }
  return null
}

function fromEvent(key: string, kind: string | undefined, event: BoardEvent): LinkInfo | null {
  const base = emptyInfo(key)
  if (kind === 'pr' && event.source === 'github' && event.kind === 'pr') {
    const pr = GithubPr.safeParse(event.payload)
    if (!pr.success) return null
    return { ...base, title: pr.data.title, ...prState(pr.data) }
  }
  if (kind === 'ticket' && event.source === 'jira' && event.kind === 'issue') {
    const issue = JiraIssue.safeParse(event.payload)
    if (!issue.success) return null
    return {
      ...base,
      title: issue.data.summary,
      url: issue.data.url,
      state: issue.data.status,
      tone: issue.data.statusCategory === 'done' ? 'ok' : 'neutral'
    }
  }
  if (kind === 'herdr-pane' && event.source === 'herdr') {
    if (event.kind !== 'agent-status' && event.kind !== 'focus') return null
    const schema = event.kind === 'agent-status' ? HerdrAgentStatus : HerdrFocus
    const pane = schema.safeParse(event.payload)
    if (!pane.success) return null
    const status = pane.data.agent ? pane.data.agentStatus : null
    return {
      ...base,
      title: pane.data.tabLabel ?? pane.data.workspaceLabel,
      state: status && status !== 'unknown' ? status : null,
      tone: status === 'working' || status === 'blocked' ? 'agent' : 'neutral'
    }
  }
  if (kind === 'claude-session' && event.source === 'claude' && event.kind === 'session') {
    const session = ClaudeSession.safeParse(event.payload)
    if (!session.success) return null
    const last = session.data.prompts.at(-1)
    return {
      ...base,
      title: session.data.title,
      quote: last ? { author: 'You', text: last, ts: session.data.updatedAt } : null
    }
  }
  if (kind === 'slack' && event.source === 'slack' && event.kind === 'message') {
    const message = SlackMessage.safeParse(event.payload)
    if (!message.success) return null
    return {
      ...base,
      title: conversationName(message.data),
      quote: { author: message.data.author, text: message.data.text, ts: event.ts }
    }
  }
  return null
}

function conversationName(message: SlackMessage): string | null {
  if (message.channelName) return `#${message.channelName}`
  if (message.isGroupDm) return 'Group DM'
  if (message.isDm) return message.authorIsMe ? 'DM' : `DM with ${message.author}`
  return null
}

function prState(pr: GithubPr): Pick<LinkInfo, 'state' | 'tone'> {
  if (pr.state === 'merged') return { state: 'Merged', tone: 'ok' }
  if (pr.state === 'closed') return { state: 'Closed', tone: 'neutral' }
  if (pr.ci === 'failing') return { state: 'CI failing', tone: 'bad' }
  if (pr.reviewState === 'changes_requested') return { state: 'Changes asked', tone: 'bad' }
  if (pr.reviewAskedOfMe) return { state: 'Review asked of you', tone: 'neutral' }
  if (pr.reviewState === 'approved') return { state: 'Approved', tone: 'ok' }
  if (pr.draft) return { state: 'Draft', tone: 'neutral' }
  if (pr.ci === 'passing') return { state: 'CI passing', tone: 'ok' }
  if (pr.ci === 'pending') return { state: 'CI running', tone: 'neutral' }
  return { state: pr.reviewState === 'pending' ? 'Waiting for review' : null, tone: 'neutral' }
}
