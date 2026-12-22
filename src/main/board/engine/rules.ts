import {
  ClaudeSession,
  GithubPr,
  HerdrAgentStatus,
  HerdrPaneClosed,
  JiraIssue,
  SlackMessage,
  linkKey,
  type BoardEvent,
  type Card,
  type Column,
  type HerdrPaneInfo,
  type Lane
} from '@shared/board'
import type { BoardStore } from '../store'
import { keyName, movedTo, type Cards } from './cards'
import {
  cleanTitle,
  workName,
  paneKeys,
  payloadOf,
  sessionKeyOf,
  tabName,
  type ContextTracker,
  type SessionWork
} from './context'
import { byStrength, isIdentityKey, prUrlOf } from './links'
import { folderName, shorten, titleFromBranch } from './text'
import type { TicketKeys } from './tickets'
import type { Timeline } from './timeline'

/** How long after a new Slack message the reasoner runs, so a burst of messages makes one run. */
export const SLACK_REASON_DELAY_MS = 2 * 60_000
/** How long after a new Claude session is first read the reasoner runs, so a start of day makes one run. */
export const SESSION_REASON_DELAY_MS = 2 * 60_000
/** A pull request nobody touched for this long gets no new card: it is old news, not today's work. */
export const PR_MAX_AGE_MS = 30 * 24 * 60 * 60_000

export interface RulesDeps {
  store: BoardStore
  cards: Cards
  timeline: Timeline
  tracker: ContextTracker
  tickets: TicketKeys
  now(): number
  /** I'm looking at this herdr pane right now. */
  lookingAt(paneId: string): boolean
  /** Asks the reasoner to run at `at` (or later, within its limits). */
  reason(at: number): void
}

interface Place {
  column: Column
  lane: Lane | null
  reason: string
  fact?: boolean
}

/**
 * The rules for events that clearly say where a card goes: agents, pull
 * requests, Jira issues and Slack messages. Code only; anything unclear is
 * left to the reasoner. Every move says why in the card's trail.
 */
export class Rules {
  /** The card each pane's agent last worked on, so closing the pane later can still find it. */
  private readonly lastAgentCard = new Map<string, string>()

  constructor(private readonly deps: RulesDeps) {}

  handle(event: BoardEvent): void {
    switch (`${event.source}:${event.kind}`) {
      case 'herdr:agent-status':
        return this.agentStatus(event)
      case 'herdr:pane-closed':
        return this.paneClosed(event)
      case 'claude:session':
        return this.claudeSession(event)
      case 'github:pr':
        return this.pullRequest(event)
      case 'jira:issue':
        return this.jiraIssue(event)
      case 'slack:message':
        return this.slackMessage(event)
      default:
        return
    }
  }

  /** Cards with an agent working on them now. */
  agentCards(): Set<string> {
    const ids = new Set<string>()
    for (const paneId of this.deps.timeline.workingPanes()) {
      const cardId = this.deps.timeline.agentSpan(paneId)?.cardId
      if (cardId) ids.add(cardId)
    }
    return ids
  }

  /** An agent ran in the pane before this event. */
  private hadAgent(paneId: string, event: BoardEvent): boolean {
    return this.deps.store
      .eventsWithField('herdr', 'agent-status', 'paneId', paneId, 2)
      .some((each) => each.id !== event.id && each.ts <= event.ts)
  }

  private agentStatus(event: BoardEvent): void {
    const pane = payloadOf(HerdrAgentStatus, event)
    if (!pane) return
    const { cards, timeline, tracker } = this.deps
    const shared = tracker.sharedCheckout(pane)
    const work = tracker.sessionWork(pane, shared)
    const keys = paneKeys(pane, shared, this.deps.tickets, work)
    const folderSaysNothing = shared || !!work?.ignoreFolder
    const eventKeys = folderSaysNothing
      ? event.keys.filter((key) => !key.startsWith('branch:'))
      : event.keys
    const matchKeys = byStrength([...keys.matchKeys, ...eventKeys])
    const find = { branchKey: keys.branchKey, sessionKey: keys.sessionKey }
    const by = { actor: 'rules' as const, eventIds: [event.id] }
    const tab = tabName(pane)

    if (pane.agentStatus === 'working') {
      let card = cards.find(matchKeys, find)
      // A tab named after a card is that card's work, but only for its first agent: a later
      // session in the same pane is new work, whatever the tab is called.
      const named = card || this.hadAgent(pane.paneId, event) ? null : cards.namedBy(pane.tabLabel)
      if (card) {
        card =
          cards.link(card.id, keys.joinKeys, {
            ...by,
            reason: `Linked ${names(keys.joinKeys)}: the agent in ${tab} works on it`
          }) ?? card
      } else if (named) {
        card =
          cards.link(named.id, keys.joinKeys, {
            ...by,
            reason: `Linked ${names(keys.joinKeys)}: the agent's ${tab} is named after it`
          }) ?? named
      } else if (keys.joinKeys.length > 0) {
        const where = pane.branch && keys.branchKey ? `on ${pane.branch}` : `in ${tab}`
        card = cards.create(
          {
            title: paneTitle(pane, work),
            column: 'in_progress',
            lane: 'agents',
            links: keys.joinKeys,
            label: 'development'
          },
          { ...by, reason: `Created: an agent started ${where}` }
        )
      }
      timeline.agentStarted(
        pane.paneId,
        event.ts,
        {
          herdr: {
            workspace: pane.workspaceLabel ?? pane.workspaceId,
            tab: pane.tabLabel ?? pane.tabId,
            pane: pane.paneId,
            ...(pane.agentSessionId ? { session: pane.agentSessionId } : {})
          },
          repo:
            work?.repo ??
            (pane.repoPath && pane.branch && !work?.ignoreFolder
              ? { path: pane.repoPath, branch: pane.branch }
              : null)
        },
        `${agentName(pane.agent)}, on its own`,
        card?.id ?? null
      )
      if (card && card.column !== 'done' && card.lane !== 'focused') {
        cards.move(card, 'in_progress', 'agents', {
          ...by,
          reason: `${movedTo('in_progress', 'agents')}: the agent in ${tab} started working`
        })
      }
      return
    }

    const span = timeline.agentStopped(pane.paneId, event.ts)
    if (span?.cardId) this.lastAgentCard.set(pane.paneId, span.cardId)
    // A session often names itself only after it started working; the card its work went to is its own.
    const sessionKey = sessionKeyOf(pane)
    const worked = span?.cardId ? cards.get(span.cardId) : null
    if (sessionKey && worked && worked.column !== 'done' && !worked.links.includes(sessionKey)) {
      cards.link(worked.id, [sessionKey], {
        ...by,
        reason: `Linked ${names([sessionKey])}: the agent in ${tab} worked on it`
      })
    }
    const wasWorking = span !== null || pane.previous === 'working'
    const cardId = span?.cardId ?? cards.find(matchKeys, find)?.id
    const card = cardId ? cards.get(cardId) : null
    if (!card || card.column === 'done' || card.lane === 'focused') return
    if (this.agentCards().has(card.id)) return
    if (pane.agentStatus === 'blocked') {
      cards.move(card, 'in_progress', 'waiting_me', {
        ...by,
        reason: `${movedTo('in_progress', 'waiting_me')}: the agent in ${tab} is waiting for your answer`
      })
    } else if ((pane.agentStatus === 'done' || pane.agentStatus === 'idle') && wasWorking) {
      if (this.deps.lookingAt(pane.paneId)) return
      cards.move(card, 'in_progress', 'waiting_me', {
        ...by,
        reason: `Agent stopped in ${tab}, so it left Agents working`
      })
    }
  }

  /**
   * A session's transcript says more about the work than its tab: the card
   * of each agent working in it now gains the session and the branches it
   * edits (a card with the same branch is then merged in), and the threads,
   * PRs and tickets I gave it that no card has yet. An agent with no card yet
   * gets one.
   */
  private claudeSession(event: BoardEvent): void {
    const session = payloadOf(ClaudeSession, event)
    if (!session) return
    const { cards, store, timeline, tracker } = this.deps
    const sessionKey = linkKey.claudeSession(session.sessionId)
    const seen = store.eventsWithKey(sessionKey).filter((each) => each.source === 'claude')
    if (seen.length <= 1) this.deps.reason(this.deps.now() + SESSION_REASON_DELAY_MS)
    const by = { actor: 'rules' as const, eventIds: [event.id] }
    for (const paneId of timeline.workingPanes()) {
      const pane = tracker.panes.get(paneId)?.info
      const span = timeline.agentSpan(paneId)
      if (!pane || !span || pane.agentSessionId !== session.sessionId) continue
      const shared = tracker.sharedCheckout(pane)
      const work = tracker.sessionWork(pane, shared)
      const keys = paneKeys(pane, shared, this.deps.tickets, work)
      const tab = tabName(pane)
      let card = span.cardId ? cards.get(span.cardId) : null
      if (card?.column === 'done') continue
      if (!card) {
        if (keys.joinKeys.length === 0) continue
        card =
          cards.find(keys.matchKeys, { branchKey: keys.branchKey, sessionKey }) ??
          cards.create(
            {
              title: paneTitle(pane, work),
              column: 'in_progress',
              lane: 'agents',
              links: keys.joinKeys,
              label: 'development'
            },
            { ...by, reason: `Created: the agent in ${tab} works on it` }
          )
      }
      const fresh = keys.joinKeys.filter((key) => !card?.links.includes(key))
      const kept =
        fresh.length > 0
          ? cards.link(card.id, fresh, {
              ...by,
              reason: `Linked ${names(fresh)}: the Claude session in ${tab} works on it`
            })
          : card
      let final = kept ?? card
      // A link I paste may only be an example ("like in this PR"), so one that
      // another card has would merge unrelated work: those are left to the reasoner.
      const given = session.links.filter((key) => store.cardsWithKey(key).length === 0)
      if (given.length > 0) {
        final =
          cards.link(final.id, given, {
            ...by,
            reason: `Linked ${names(given)}: I gave them to the Claude session in ${tab}`
          }) ?? final
      }
      if (final.id !== span.cardId) timeline.setCard(span.id, final.id)
    }
    this.sessionAbout(session, sessionKey, by)
  }

  /**
   * A session that edits nothing (a review, a question) has no branch to find
   * its card by, but it often says what it is about: "check PR <url>". Its
   * title and first message name the work; later messages wander. Only one
   * open card may match, and a session already on a card stays there: linking
   * it to a second card would merge the two.
   */
  private sessionAbout(
    session: ClaudeSession,
    sessionKey: string,
    by: { actor: 'rules'; eventIds: string[] }
  ): void {
    const { cards, store, tickets } = this.deps
    if (store.cardsWithKey(sessionKey).length > 0) return
    const text = [session.title ?? '', session.prompts[0] ?? ''].join('\n')
    const prs = [...text.matchAll(/https?:\/\/github\.com\/[^\s)>\]]+/g)]
      .map((match) => prUrlOf(match[0]))
      .filter((url): url is string => url !== null)
      .map(linkKey.pr)
    const named = [...new Set([...prs, ...tickets.keysIn(text)])]
    const found = cards.openWithIdentity(named)
    if (found.length !== 1) return
    const card = found[0]
    const why = names(named.filter((key) => card.links.includes(key)))
    cards.link(card.id, [sessionKey], {
      ...by,
      reason: `Linked the Claude session "${shorten(session.title ?? session.sessionId, 60)}": it is about ${why}`
    })
  }

  private paneClosed(event: BoardEvent): void {
    const closed = payloadOf(HerdrPaneClosed, event)
    if (!closed) return
    const span = this.deps.timeline.agentStopped(closed.paneId, event.ts)
    // The agent may have stopped while I watched its pane, which kept its card in Agents working.
    const cardId = span?.cardId ?? this.lastAgentCard.get(closed.paneId)
    this.lastAgentCard.delete(closed.paneId)
    const card = cardId ? this.deps.cards.get(cardId) : null
    if (!card || card.lane !== 'agents' || this.agentCards().has(card.id)) return
    this.deps.cards.move(card, 'in_progress', 'waiting_me', {
      actor: 'rules',
      eventIds: [event.id],
      reason: `${movedTo('in_progress', 'waiting_me')}: the herdr pane of its agent closed`
    })
  }

  /**
   * Someone else's PR (a review) only ever touches the card linked by its own
   * `pr:` key, so it never moves my work card on the same ticket. My PR joins
   * the card of its branch or ticket, but only a card linked by the PR or its
   * branch follows it to Done: a ticket often has several PRs.
   */
  private pullRequest(event: BoardEvent): void {
    const pr = payloadOf(GithubPr, event)
    if (!pr) return
    const { cards, store, tracker } = this.deps
    const prKey = linkKey.pr(pr.url)
    const repoPath = tracker.repoNamed(pr.repo.split('/').pop() ?? pr.repo)
    const branchKey = repoPath ? linkKey.branch(repoPath, pr.branch) : null
    const keys = pr.isMine
      ? byStrength([
          ...event.keys,
          prKey,
          ...this.deps.tickets.keysIn(pr.title),
          ...this.deps.tickets.keysIn(pr.branch),
          ...(branchKey ? [branchKey] : [])
        ])
      : [prKey]
    const joinKeys = keys.filter(isIdentityKey)
    const number = `#${pr.number}`
    const by = { actor: 'event' as const, eventIds: [event.id] }
    if (store.eventsWithKey(prKey).length <= 1) this.deps.reason(this.deps.now())

    const matched = cards.openWithIdentity(joinKeys)
    let card: Card | null =
      matched.length > 1
        ? cards.merge(matched, `both are about PR ${number}`, [event.id])
        : (matched[0] ?? cards.find(keys, { includeDone: true }))
    const wasAsked =
      !pr.isMine &&
      store
        .eventsWithKey(prKey)
        .some((each) => each.source === 'github' && payloadOf(GithubPr, each)?.reviewAskedOfMe)
    const place = prPlace(pr, wasAsked)

    if (!card) {
      if (pr.state !== 'open' || (!pr.isMine && !pr.reviewAskedOfMe)) return
      if (event.ts - Date.parse(pr.updatedAt) > PR_MAX_AGE_MS) return
      const dismissed = cards.dismissedFor([prKey])
      // Dismissed stays dismissed: only a review asked of me again brings the card back.
      if (
        dismissed &&
        (pr.isMine || !this.askedAgainSince(prKey, dismissed.dismissedAt, event.id))
      ) {
        return
      }
      cards.create(
        {
          title: pr.isMine ? pr.title : `Review: ${pr.title}`,
          column: place?.column ?? 'today',
          lane: place?.lane ?? null,
          links: joinKeys,
          label: pr.isMine ? 'development' : 'code-review'
        },
        {
          ...by,
          reason: pr.isMine
            ? `Created: you opened PR ${number}`
            : `Created: a review was asked of you on PR ${number}`
        }
      )
      return
    }
    if (card.column === 'done') {
      if (!pr.isMine && pr.state === 'open' && pr.reviewAskedOfMe) {
        cards.move(card, 'in_progress', 'waiting_me', {
          ...by,
          fact: true,
          reason: `${movedTo('in_progress', 'waiting_me')}: a review was asked of you again on PR ${number}`
        })
      }
      return
    }
    // Only by a ticket: the PR is one of maybe several for it, so it neither joins nor closes the card.
    const own = [prKey, ...keys.filter((key) => key.startsWith('branch:'))]
    const strong = card.links.some((key) => own.includes(key))
    if (pr.isMine && !strong) {
      if (place && !place.fact && card.lane !== 'focused' && card.lane !== 'agents') {
        cards.move(card, place.column, place.lane, { ...by, reason: place.reason })
      }
      return
    }
    const fresh = joinKeys.filter((key) => !card?.links.includes(key))
    if (fresh.length > 0) {
      const why = card.links.some((key) => key.startsWith('branch:'))
        ? 'it was opened from this branch'
        : `it shares ${names(joinKeys.filter((key) => card?.links.includes(key)))}`
      card = cards.link(card.id, fresh, { ...by, reason: `Linked PR ${number}: ${why}` }) ?? card
    }
    if (pr.isMine) {
      card = cards.labelIfNone(card, 'development', { ...by, why: `it has your PR ${number}` })
    } else if (pr.reviewAskedOfMe && card.links.includes(prKey)) {
      card = cards.labelIfNone(card, 'code-review', {
        ...by,
        why: `a review was asked of you on PR ${number}`
      })
    }
    if (!place) return
    if (!place.fact && (card.lane === 'focused' || card.lane === 'agents')) return
    if (place.column === 'done' && this.otherOpenPr(card, prKey)) return
    cards.move(card, place.column, place.lane, { ...by, reason: place.reason, fact: place.fact })
  }

  /** One of the card's other pull requests is still open, so this one ending doesn't finish it. */
  private otherOpenPr(card: Card, prKey: string): boolean {
    return card.links.some((key) => {
      if (!key.startsWith('pr:') || key === prKey) return false
      const latest = this.deps.store.latestEventWithKey(key, { source: 'github', kinds: ['pr'] })
      return latest ? payloadOf(GithubPr, latest)?.state === 'open' : false
    })
  }

  /**
   * The review was asked of me again after `since`: an event since then said it was not
   * asked of me (done, or taken off), and this one says it is. New pushes don't count.
   */
  private askedAgainSince(prKey: string, since: number, eventId: string): boolean {
    const later = this.deps.store
      .eventsWithKey(prKey)
      .filter((each) => each.source === 'github' && each.ts >= since && each.id !== eventId)
    return later.some((each) => payloadOf(GithubPr, each)?.reviewAskedOfMe === false)
  }

  private jiraIssue(event: BoardEvent): void {
    const issue = payloadOf(JiraIssue, event)
    if (!issue) return
    const key = linkKey.ticket(issue.key)
    if (this.deps.store.eventsWithKey(key).filter((e) => e.source === 'jira').length <= 1) {
      this.deps.reason(this.deps.now())
    }
    if (issue.statusCategory !== 'done') return
    for (const card of this.deps.cards.openWithIdentity([key])) {
      this.deps.cards.move(card, 'done', null, {
        actor: 'event',
        eventIds: [event.id],
        fact: true,
        reason: `Done: ${issue.key} went to ${issue.status}`
      })
    }
  }

  private slackMessage(event: BoardEvent): void {
    const message = payloadOf(SlackMessage, event)
    if (!message) return
    const { cards } = this.deps
    const keys = byStrength([...event.keys, ...this.deps.tickets.keysIn(message.text)])
    const joinKeys = keys.filter(isIdentityKey)
    const by = { actor: 'event' as const, eventIds: [event.id] }
    const card = cards.find(keys)

    if (message.isSelfNote) {
      if (card) return
      const title = shorten(message.text.split('\n')[0] ?? message.text, 80)
      if (!title) return
      cards.create(
        { title, column: 'today', links: joinKeys },
        { ...by, reason: 'Created: a note you sent yourself in Slack' }
      )
      return
    }

    // Mine too: Claude judges whether my reply settles an ask; a reply alone may not.
    this.deps.reason(this.deps.now() + SLACK_REASON_DELAY_MS)
    if (!card) return
    const linked =
      cards.link(card.id, joinKeys, {
        ...by,
        reason: 'Linked the Slack thread: it is about this'
      }) ?? card
    if (!message.authorIsMe && linked.lane === 'waiting_others') {
      cards.move(linked, 'in_progress', 'waiting_me', {
        ...by,
        reason: `${movedTo('in_progress', 'waiting_me')}: ${message.author} replied in Slack`
      })
    }
  }
}

/**
 * Where a pull request puts its card; null: it says nothing about that.
 * `wasAsked`: a review of this PR (not mine) was asked of me before.
 */
function prPlace(pr: GithubPr, wasAsked: boolean): Place | null {
  const number = `#${pr.number}`
  const waitingMe = (why: string): Place => ({
    column: 'in_progress',
    lane: 'waiting_me',
    reason: `${movedTo('in_progress', 'waiting_me')}: ${why}`
  })
  const done = (reason: string): Place => ({ column: 'done', lane: null, reason, fact: true })
  if (pr.state === 'merged') return done(`Done: PR ${number} was merged`)
  if (pr.state === 'closed') return done(`Done: PR ${number} was closed without merging`)
  if (!pr.isMine) {
    if (pr.reviewAskedOfMe) return waitingMe(`a review was asked of you on PR ${number}`)
    // GitHub stops asking once my review is in.
    return wasAsked ? done(`Done: your review is in on PR ${number}`) : null
  }
  if (pr.ci === 'failing') return waitingMe(`CI is failing on your PR ${number}`)
  if (pr.reviewState === 'changes_requested')
    return waitingMe(`changes were asked on your PR ${number}`)
  if (pr.reviewState === 'approved') return waitingMe(`your PR ${number} was approved`)
  if (pr.draft) return null
  return {
    column: 'in_progress',
    lane: 'waiting_others',
    reason: `${movedTo('in_progress', 'waiting_others')}: your PR ${number} waits for review, with nothing for you to do`
  }
}

function names(keys: string[]): string {
  return keys.map(keyName).join(', ')
}

function agentName(agent: string | null): string {
  const name = agent?.trim() || 'agent'
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * A title for an agent's new card: the session's own title says the most,
 * a pane or tab name the least (many are named after a tool, not the work).
 * An agent's pane title is its session's title, which can come before the
 * session is read.
 */
function paneTitle(
  pane: Pick<HerdrPaneInfo, 'tabLabel' | 'paneLabel' | 'branch' | 'title' | 'agent'>,
  work: SessionWork | null
): string {
  const branch = work?.repo?.branch ?? (work?.ignoreFolder ? null : pane.branch)
  return (
    work?.title ??
    (work || pane.agent ? cleanTitle(pane.title) : null) ??
    (branch && work?.strongBranchKeys.length ? titleFromBranch(branch) : null) ??
    (work?.ignoreFolder && work.repo ? folderName(work.repo.path) : null) ??
    workName(pane) ??
    (branch ? titleFromBranch(branch) : null) ??
    cleanTitle(pane.title) ??
    'Agent work'
  )
}
