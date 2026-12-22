import {
  ChromeTab,
  ClaudeSession,
  GitBranch,
  HerdrAgentStatus,
  HerdrFocus,
  HerdrPaneClosed,
  HerdrPanes,
  HerdrTabRenamed,
  IdeProjects,
  JournalGoals,
  MacAppFocus,
  MacHelperStatus,
  MacWindow,
  parseBranchKey,
  type BoardEvent,
  type BoardSettings,
  type Context,
  type HerdrPaneInfo,
  type Span
} from '@shared/board'
import { isIgnored } from '../ignore'
import { expandHome } from '../paths'
import { isBoardApp, payloadOf, type Observation } from './context'
import { isIdentityKey, shareableKey, shareableUrl } from './links'
import { clockTime, folderName, shorten } from './text'

/** Activity lines shown, newest kept. */
export const MAX_ACTIVITY = 400
/** Timeline entries shown, newest kept. */
export const MAX_TIMELINE = 200
/** Closed stretches shorter than this are switches on the way to somewhere, not time spent. */
const BLIP_MS = 15_000
/** Stretches of the same thing with a gap this short read as one. */
const JOIN_GAP_MS = 2 * 60_000
/** An app switch this close before a window event of the same app says nothing more. */
const SAME_SWITCH_MS = 5_000

type Titles = (title: string | null | undefined) => string | null

/** A card link as the reasoner sees it: branches by repo name, URLs cut outside work sites. */
export function displayKey(key: string): string {
  const branch = parseBranchKey(key)
  if (branch) return `branch:${folderName(branch.repoPath)}@${branch.branch}`
  return shareableKey(key)
}

/** Keys Claude may add to a card: identity keys it was shown, but not branches (shown by repo name only). */
export function usableKey(key: string): boolean {
  return (isIdentityKey(key) && !key.startsWith('branch:')) || key.startsWith('claude-session:')
}

/**
 * Every event that is not Slack, GitHub or Jira, one short line each, oldest
 * first. What only matters as a latest state (agent status, the pane list,
 * IDE projects, sessions, goals, the helper) is one line per thing, at its
 * last change. Private apps, the Board's own windows and ignored titles never
 * get in.
 */
export function activityLines(
  events: BoardEvent[],
  settings: BoardSettings,
  keys: Set<string>
): string[] {
  const titles: Titles = (title) =>
    title && !isIgnored(title, settings.ignoreTitlePatterns) ? shorten(title, 120) : null
  const lines: { ts: number; text: string; mac?: string; page?: string }[] = []
  const latest = new Map<string, { ts: number; text: string }>()
  const changes = new Map<string, number>()
  let previous: string | null = null
  /** The Chrome tab last shown, as its title, so its window (titled the same) adds nothing. */
  let page: { ts: number; title: string } | null = null

  const push = (
    event: BoardEvent,
    text: string,
    extra: { mac?: string; page?: string } = {}
  ): void => {
    // The same thing again (a tab reloaded, a check-in) adds nothing.
    const same = extra.page ? extra.page : text
    if (same === previous) return
    previous = same
    lines.push({ ts: event.ts, text, ...extra })
    for (const key of event.keys) if (usableKey(key)) keys.add(key)
  }
  const keep = (event: BoardEvent, thing: string, text: string): void => {
    latest.set(thing, { ts: event.ts, text })
    changes.set(thing, (changes.get(thing) ?? 0) + 1)
    for (const key of event.keys) if (usableKey(key)) keys.add(key)
  }
  const keyText = (event: BoardEvent): string => {
    const shown = event.keys.filter(
      (key) => isIdentityKey(key) || key.startsWith('claude-session:')
    )
    return shown.length > 0 ? ` [${[...new Set(shown.map(displayKey))].join(' ')}]` : ''
  }

  // A pane joins a card through the Claude session running in it.
  const paneLine = (pane: HerdrPaneInfo): string => {
    const session = pane.agentSessionId ? `claude-session:${pane.agentSessionId}` : null
    if (session) keys.add(session)
    return `${paneText(pane, titles)}${session ? ` [${session}]` : ''}`
  }

  for (const event of events) {
    switch (`${event.source}:${event.kind}`) {
      case 'mac:app-focus': {
        const app = payloadOf(MacAppFocus, event)
        if (!app || hidden(app.bundleId, settings)) break
        push(event, `mac: ${app.name}`, { mac: app.bundleId })
        break
      }
      case 'mac:window': {
        const win = payloadOf(MacWindow, event)
        if (!win || win.private || hidden(win.bundleId, settings)) break
        const title = titles(win.title)
        // Chrome's window is titled after its tab, which the Chrome line already shows.
        if (title && page && Math.abs(event.ts - page.ts) <= SAME_SWITCH_MS) {
          if (title.startsWith(page.title.slice(0, 60))) break
        }
        const last = lines.at(-1)
        // The app switch and its window come together: one line says both.
        if (last?.mac === win.bundleId && event.ts - last.ts <= SAME_SWITCH_MS) {
          lines.pop()
          previous = lines.at(-1)?.text ?? null
        }
        push(event, title ? `mac: ${win.name} — "${title}"${keyText(event)}` : `mac: ${win.name}`, {
          mac: win.bundleId
        })
        break
      }
      case 'mac:helper-status': {
        const status = payloadOf(MacHelperStatus, event)
        if (status)
          keep(event, 'helper', `mac helper: window titles ${status.accessibility ? 'on' : 'off'}`)
        break
      }
      case 'power:away':
      case 'power:active':
      case 'power:paused': {
        const reason = (event.payload as { reason?: unknown } | null)?.reason
        push(event, `power: ${event.kind}${typeof reason === 'string' ? ` (${reason})` : ''}`)
        break
      }
      case 'herdr:focus': {
        const pane = payloadOf(HerdrFocus, event)
        if (pane) push(event, `herdr: focused ${paneLine(pane)}${keyText(event)}`)
        break
      }
      case 'herdr:agent-status': {
        const pane = payloadOf(HerdrAgentStatus, event)
        if (!pane) break
        keep(event, `agent:${pane.paneId}`, `herdr agent: ${paneLine(pane)}${keyText(event)}`)
        break
      }
      case 'herdr:panes': {
        const all = payloadOf(HerdrPanes, event)
        if (!all) break
        const panes = all.panes.map(paneLine).join('; ')
        keep(event, 'panes', `herdr panes: ${panes}`)
        break
      }
      case 'herdr:tab-renamed': {
        const tab = payloadOf(HerdrTabRenamed, event)
        const label = titles(tab?.label)
        if (label) push(event, `herdr: tab renamed to "${label}"${keyText(event)}`)
        break
      }
      case 'herdr:pane-closed': {
        const closed = payloadOf(HerdrPaneClosed, event)
        if (closed) push(event, `herdr: pane ${closed.paneId} closed`)
        break
      }
      case 'git:branch': {
        const git = payloadOf(GitBranch, event)
        if (!git) break
        const from = git.previous ? `${git.previous} → ` : ''
        push(event, `git: ${git.repoName} ${from}${git.branch}${keyText(event)}`)
        break
      }
      case 'chrome:tab': {
        const tab = payloadOf(ChromeTab, event)
        if (!tab) break
        if (!tab.url) break
        const title = titles(tab.title)
        const url = shareableUrl(tab.url).replace(/#.*$/, '')
        const last = lines.at(-1)
        // Chrome's window line came first: the tab line says the same and more.
        if (title && last?.mac && last.text.includes(`"${title.slice(0, 60)}`)) {
          lines.pop()
          previous = lines.at(-1)?.page ?? lines.at(-1)?.text ?? null
        }
        page = title ? { ts: event.ts, title } : null
        // Moving around one page (its files, an anchor) is the same page.
        const pr = event.keys.find((key) => key.startsWith('pr:'))
        push(event, `chrome: ${title ? `"${title}" ` : ''}${url}${title ? keyText(event) : ''}`, {
          page: `chrome|${title ?? ''}|${pr ?? url}`
        })
        break
      }
      case 'claude:session': {
        const session = payloadOf(ClaudeSession, event)
        if (!session) break
        const shut = privateRepos(session, settings)
        if (shut.length > 0) {
          keep(
            event,
            `session:${session.sessionId}`,
            `claude session claude-session:${session.sessionId}: private, in ${shut.join(', ')}`
          )
          break
        }
        const asked = session.prompts.filter(
          (prompt) => !isIgnored(prompt, settings.ignoreTitlePatterns)
        )
        const title = titles(session.title)
        const repos = session.repos.map(
          (repo) => `${folderName(repo.repoPath)}@${repo.branch ?? '?'}`
        )
        keep(
          event,
          `session:${session.sessionId}`,
          [
            `claude session claude-session:${session.sessionId}:`,
            title ? `"${title}"` : null,
            session.cwd ? `in ${folderName(session.cwd)}` : null,
            repos.length > 0 ? `edits ${repos.join(', ')}` : null,
            asked.length > 0 ? `last asked "${shorten(asked.at(-1) ?? '', 150)}"` : null
          ]
            .filter(Boolean)
            .join(' ')
        )
        break
      }
      case 'ide:projects': {
        const ide = payloadOf(IdeProjects, event)
        if (!ide) break
        const projects = ide.projects.map((project) =>
          project.repoPath
            ? `${project.name} (${folderName(project.repoPath)}@${project.branch ?? '?'})`
            : project.name
        )
        keep(
          event,
          `ide:${ide.bundleId}`,
          `ide ${ide.app}: ${projects.join(', ') || 'nothing open'}`
        )
        break
      }
      case 'journal:goals': {
        const journal = payloadOf(JournalGoals, event)
        if (!journal) break
        const goals = journal.goals.filter((goal) => !isIgnored(goal, settings.ignoreTitlePatterns))
        keep(event, 'goals', `journal goals: ${goals.join(' | ') || 'none'}`)
        break
      }
      default:
        break
    }
  }

  const states = [...latest].map(([thing, { ts, text }]) => {
    const count = changes.get(thing) ?? 1
    return { ts, text: count > 1 ? `${text} (${count} changes)` : text }
  })
  return [...lines, ...states]
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_ACTIVITY)
    .map(({ ts, text }) => `${clockTime(ts)} ${text}`)
}

export interface TimelineEntry {
  shown: Record<string, unknown>
  spanIds: string[]
}

/**
 * Today's stretches of mine, of my agents and away, oldest first, with the
 * card each is linked to, so Claude can link time and fix a wrong link.
 * Stretches of the same thing close together read as one; short switches on
 * the way somewhere are left out. Private time and the Board's own windows
 * never get in.
 */
export function timelineEntries(
  spans: Span[],
  cardRef: (cardId: string | null) => string | null,
  settings: BoardSettings
): TimelineEntry[] {
  const titles: Titles = (title) =>
    title && !isIgnored(title, settings.ignoreTitlePatterns) ? shorten(title, 120) : null
  const kept = spans
    .filter((span) => span.kind === 'me' || span.kind === 'agent' || span.kind === 'away')
    .filter((span) => !span.context?.private && !isBoardApp(span.context))
    .filter((span) => span.end === null || span.end - span.start >= BLIP_MS)
    .sort((a, b) => a.start - b.start)

  const runs: { first: Span; end: number | null; ids: string[]; sig: string }[] = []
  const open = new Map<string, (typeof runs)[number]>()
  for (const span of kept) {
    const sig = `${span.kind}|${span.cardId ?? ''}|${contextSig(span.context)}`
    // Agent stretches overlap mine, so each kind joins its own runs.
    const run = open.get(span.kind)
    if (run && run.sig === sig && run.end !== null && span.start - run.end <= JOIN_GAP_MS) {
      run.end = span.end
      run.ids.push(span.id)
      continue
    }
    const next = { first: span, end: span.end, ids: [span.id], sig }
    runs.push(next)
    open.set(span.kind, next)
  }

  return runs.slice(-MAX_TIMELINE).map((run, index) => {
    const { first } = run
    const context = first.context
    return {
      spanIds: run.ids,
      shown: {
        id: `s${index + 1}`,
        from: clockTime(first.start),
        to: run.end === null ? 'now' : clockTime(run.end),
        ...(first.kind === 'me' ? {} : { kind: first.kind }),
        ...(first.kind === 'away' ? {} : contextShown(context, titles)),
        ...(first.kind === 'away' ? {} : { card: cardRef(first.cardId) })
      }
    }
  })
}

/** What I'm on now, with the keys it has and the card my time goes to. */
export function currentShown(
  span: Span | null,
  obs: Observation | null,
  cardRef: (cardId: string | null) => string | null,
  timelineRef: (spanId: string) => string | null,
  settings: BoardSettings,
  keys: Set<string>
): Record<string, unknown> | null {
  if (!span || span.kind !== 'me' || span.end !== null) return null
  if (span.context?.private || isBoardApp(span.context) || obs?.kind === 'private') return null
  const titles: Titles = (title) =>
    title && !isIgnored(title, settings.ignoreTitlePatterns) ? shorten(title, 120) : null
  const shownKeys = (obs?.matchKeys ?? []).filter(
    (key) => isIdentityKey(key) || key.startsWith('claude-session:')
  )
  for (const key of shownKeys) if (usableKey(key)) keys.add(key)
  return {
    span: timelineRef(span.id),
    since: clockTime(span.start),
    ...contextShown(span.context, titles),
    keys: [...new Set(shownKeys.map(displayKey))],
    card: cardRef(span.cardId)
  }
}

function contextShown(context: Context | null, titles: Titles): Record<string, unknown> {
  if (!context) return {}
  const chromeTitle = titles(context.chrome?.title)
  return {
    ...(context.app ? { app: context.app.name } : {}),
    ...(titles(context.meeting) ? { meeting: titles(context.meeting) } : {}),
    ...(context.repo ? { repo: folderName(context.repo.path), branch: context.repo.branch } : {}),
    ...(context.herdr ? { herdrTab: context.herdr.tab } : {}),
    ...(context.herdr?.session ? { session: `claude-session:${context.herdr.session}` } : {}),
    ...(context.chrome
      ? {
          url: shareableUrl(context.chrome.url),
          ...(chromeTitle ? { title: chromeTitle } : {})
        }
      : {}),
    ...(titles(context.windowTitle) &&
    !(chromeTitle && context.windowTitle?.startsWith(chromeTitle.slice(0, 60)))
      ? { window: titles(context.windowTitle) }
      : {})
  }
}

function contextSig(context: Context | null): string {
  if (!context) return ''
  return [
    context.app?.bundleId,
    context.meeting,
    context.windowTitle,
    context.herdr?.pane,
    context.herdr?.session,
    context.repo ? `${context.repo.path}@${context.repo.branch}` : null,
    context.chrome?.url
  ].join('|')
}

function paneText(pane: HerdrPaneInfo, titles: Titles): string {
  const tab = titles(pane.tabLabel)
  const name = titles(pane.paneLabel)
  const title = titles(pane.title)
  return [
    tab ? `tab "${tab}"` : name ? null : `pane ${pane.paneId}`,
    name ? `pane "${name}"` : null,
    pane.repoPath ? `${folderName(pane.repoPath)}@${pane.branch ?? '?'}` : null,
    pane.agent ? `${pane.agent} ${pane.agentStatus ?? ''}`.trim() : null,
    title && title !== tab ? `"${title}"` : null
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * The private repos a session runs in or works in, by folder name. Any one
 * makes the whole session private: its messages may be about that repo even
 * when it runs elsewhere.
 */
export function privateRepos(session: ClaudeSession, settings: BoardSettings): string[] {
  const roots = settings.privateSessionRepos.map(expandHome)
  const inside = (path: string): boolean =>
    roots.some((root) => path === root || path.startsWith(`${root}/`))
  const paths = [session.cwd, ...session.repos.map((repo) => repo.repoPath)]
  return [...new Set(paths.filter((path): path is string => !!path && inside(path)))].map(
    folderName
  )
}

function hidden(bundleId: string, settings: BoardSettings): boolean {
  return (
    settings.ignoreApps.includes(bundleId) ||
    isBoardApp({ ...NO_CONTEXT, app: { bundleId, name: '' } })
  )
}

const NO_CONTEXT: Context = {
  app: null,
  windowTitle: null,
  herdr: null,
  repo: null,
  chrome: null,
  private: false
}
