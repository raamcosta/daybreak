import { homedir } from 'node:os'
import type { z } from 'zod'
import {
  ChromeTab,
  ClaudeSession,
  GitBranch,
  GithubPr,
  HerdrAgentStatus,
  HerdrFocus,
  HerdrPaneClosed,
  HerdrPanes,
  HerdrTabRenamed,
  IdeProjects,
  MacAppFocus,
  MacWindow,
  boardDay,
  linkKey,
  type BoardEvent,
  type BoardSettings,
  type CardLabel,
  type Context,
  paneHost,
  type HerdrPaneInfo,
  type PaneHost,
  type IdeProject,
  type PowerMeeting
} from '@shared/board'
import type { HerdrBackend } from '@shared/settings'
import { isIgnored } from '../ignore'
import type { TicketKeys } from './tickets'
import { byStrength, isDefaultBranch, prNumberOf, prUrlOf, siteOf } from './links'
import { meetingTitle } from './meetings'
import { authorOfPrPage, folderName, shorten, titleFromBranch, titleFromPrPage } from './text'

/**
 * Terminal apps (by bundle id) for the herdr TUI: while one is frontmost, the
 * focused herdr pane is part of what I'm on.
 */
export const TERMINAL_BUNDLE_IDS: readonly string[] = ['com.mitchellh.ghostty']

/** The Herdr desktop app, which is the terminal instead when herdr runs as the app. */
export const HERDR_APP_BUNDLE_IDS: readonly string[] = ['dev.herdr.app']

/** T3 Code: while it is frontmost, its open thread is part of what I'm on. */
export const T3_BUNDLE_IDS: readonly string[] = ['com.t3tools.t3code']

export function terminalBundleIds(backend: HerdrBackend): readonly string[] {
  return backend === 'app' ? HERDR_APP_BUNDLE_IDS : TERMINAL_BUNDLE_IDS
}

/** Browsers whose tabs the Chrome extension reports: the tab only counts while one is frontmost. */
export const CHROME_BUNDLE_IDS: readonly string[] = ['com.google.Chrome']

/**
 * System apps that come to the front without meaning any work: while one is
 * frontmost, what I was on goes on (a lock or sleep is away, from power).
 */
export const SYSTEM_BUNDLE_IDS: readonly string[] = [
  'com.apple.universalcontrol',
  'com.apple.loginwindow',
  'com.apple.ScreenSaver.Engine',
  'com.apple.SecurityAgent',
  'com.apple.UserNotificationCenter',
  'com.apple.notificationcenterui',
  'com.apple.controlcenter',
  'com.apple.Spotlight',
  'com.apple.dock',
  'com.apple.WindowManager'
]

/** herdr tab labels that say nothing about the work in them. */
const UNNAMED_TAB = /^(\d+|zsh|bash|fish|sh|shell|terminal|tab|new tab|claude)$/i

/**
 * What I'm on, worked out from the latest events. `sig` is its identity:
 * when it changes, a new span may start. Parts outside the identity (a file
 * name in a window title, a renamed tab) only update the open span.
 */
/** Daybreak itself, installed and in development: looking at the Board is not work. */
const BOARD_APP_IDS: readonly string[] = ['com.rafaelcosta.daybreak', 'com.github.Electron']

export function isBoardApp(context: Context | null): boolean {
  const id = context?.app?.bundleId
  return !!id && BOARD_APP_IDS.includes(id)
}

export interface Observation {
  kind: 'me' | 'private'
  sig: string
  context: Context
  /** For the span, e.g. "Ghostty · daybreak @ board". */
  label: string
  /** For the trail, e.g. "in Android Studio on fix/x". */
  describe: string
  /** Every key that may find a card, strongest first. */
  matchKeys: string[]
  /** Keys a card found for this context gains. Non-empty means a card may be made for it. */
  joinKeys: string[]
  /** The non-default branch key, if any, so a weaker key can't pick a card of another branch. */
  branchKey: string | null
  /** The Claude session in the pane, if any, so a weaker key can't pick another session's card. */
  sessionKey: string | null
  /** The best title for a new card. */
  titleHint: string | null
  /** The label for a new card, when the context makes it clear. */
  labelHint: CardLabel | null
  /** The herdr pane, when the terminal is frontmost. */
  paneId: string | null
  /** A PR number a title names with no repo (e.g. "PR #12"), when no PR page is open. */
  prNumber: string | null
}

const PRIVATE: Observation = {
  kind: 'private',
  sig: 'private',
  context: {
    app: null,
    windowTitle: null,
    herdr: null,
    repo: null,
    chrome: null,
    private: true
  },
  label: 'Private',
  describe: 'in a private app',
  matchKeys: [],
  joinKeys: [],
  branchKey: null,
  sessionKey: null,
  titleHint: null,
  labelHint: null,
  paneId: null,
  prNumber: null
}

/**
 * What I'm on while I sit in a calendar meeting with no input: the meeting.
 * A Teams window of the same meeting already is that, so it stays as it is.
 * A private meeting (its title matches an ignore pattern) is private time.
 */
export function inMeeting(meeting: PowerMeeting, current: Observation | null): Observation {
  const { key, title } = meeting
  if (!key || !title) return PRIVATE
  if (current?.joinKeys.includes(key)) return current
  return {
    kind: 'me',
    sig: JSON.stringify(['meeting', key]),
    context: {
      app: null,
      windowTitle: null,
      herdr: null,
      repo: null,
      chrome: null,
      meeting: title,
      private: false
    },
    label: `Meeting · ${shorten(title, 60)}`,
    describe: `in the meeting "${shorten(title, 60)}"`,
    matchKeys: [key],
    joinKeys: [key],
    branchKey: null,
    sessionKey: null,
    titleHint: title,
    labelHint: 'meeting',
    paneId: null,
    prNumber: null
  }
}

/** The payload of an event, checked against its catalog schema; null when it does not fit. */
export function payloadOf<S extends z.ZodType>(schema: S, event: BoardEvent): z.infer<S> | null {
  const parsed = schema.safeParse(event.payload)
  return parsed.success ? parsed.data : null
}

/**
 * What the Claude session in a pane says about the work, beyond the pane's
 * own folder. A session often runs in one folder and edits another repo, so
 * the repos it edits beat the folder it runs in.
 */
export interface SessionWork {
  sessionKey: string
  /** The repo it works in most, among those it edits. */
  repo: { path: string; branch: string } | null
  /** Branch keys of the repos it edits, and those of them not on a default branch. */
  branchKeys: string[]
  strongBranchKeys: string[]
  /** It edits repos, none of them the pane's folder: the folder's branch says nothing. */
  ignoreFolder: boolean
  title: string | null
}

/**
 * The work of a pane's session. An edit in a checkout that other tabs share
 * says nothing about which branch the work is for, so it gives no branch.
 */
export function sessionWork(
  pane: HerdrPaneInfo,
  sharedCheckout: boolean,
  session: ClaudeSession,
  branchOf: (repoPath: string) => string | null
): SessionWork {
  const edited = session.repos.filter((repo) => repo.edits > 0)
  const usable = edited
    .filter((repo) => !(sharedCheckout && repo.repoPath === pane.repoPath))
    .flatMap((repo) => {
      const branch = branchOf(repo.repoPath) ?? repo.branch
      return branch ? [{ path: repo.repoPath, branch }] : []
    })
  const branchKeys = usable.map((repo) => linkKey.branch(repo.path, repo.branch))
  return {
    sessionKey: linkKey.claudeSession(session.sessionId),
    repo: usable[0] ?? null,
    branchKeys,
    strongBranchKeys: branchKeys.filter((_, index) => !isDefaultBranch(usable[index].branch)),
    ignoreFolder: edited.length > 0 && !edited.some((repo) => repo.repoPath === pane.repoPath),
    title: cleanTitle(session.title)
  }
}

/**
 * Keys for a herdr pane, as the herdr input would make them, plus tickets in
 * its texts. In a shared checkout (`sharedCheckout`) the branch says nothing
 * about which tab's work it is, so it is left out. With a Claude session the
 * session links, and the repos it edits add their branches; without one a
 * named tab links.
 */
export function paneKeys(
  pane: HerdrPaneInfo,
  sharedCheckout: boolean,
  tickets: TicketKeys,
  work: SessionWork | null
): {
  matchKeys: string[]
  joinKeys: string[]
  branchKey: string | null
  sessionKey: string | null
} {
  const folderCounts = !sharedCheckout && !work?.ignoreFolder
  const branch = folderCounts && pane.repoPath && pane.branch ? pane.branch : null
  const branchKey = branch && pane.repoPath ? linkKey.branch(pane.repoPath, branch) : null
  const ticketKeys = [branch, pane.tabLabel, pane.title, work?.title].flatMap((text) =>
    text ? tickets.keysIn(text) : []
  )
  const strong = [
    ...(branchKey && branch && !isDefaultBranch(branch) ? [branchKey] : []),
    ...(work?.strongBranchKeys ?? [])
  ]
  const paneKey = linkKey.herdrPane(pane.paneId)
  const sessionKey = sessionKeyOf(pane)
  const join = [
    ...strong,
    ...ticketKeys,
    ...(sessionKey ? [sessionKey] : []),
    ...(strong.length === 0 && !sessionKey && namedTab(pane.tabLabel) ? [paneKey] : [])
  ]
  return {
    matchKeys: byStrength([
      ...(branchKey ? [branchKey] : []),
      ...(work?.branchKeys ?? []),
      ...ticketKeys,
      ...(sessionKey ? [sessionKey] : []),
      paneKey
    ]),
    joinKeys: byStrength(join),
    branchKey: strong[0] ?? null,
    sessionKey
  }
}

/** The pane's Claude session as a key, when one runs there. */
export function sessionKeyOf(pane: Pick<HerdrPaneInfo, 'agentSessionId'>): string | null {
  return pane.agentSessionId ? linkKey.claudeSession(pane.agentSessionId) : null
}

/** A terminal or session title without the spinner Claude Code puts first; null when it says nothing. */
export function cleanTitle(title: string | null | undefined): string | null {
  const text = title?.replace(/^[^\p{L}\p{N}]+/u, '').trim()
  return text && !/^claude( code)?$/i.test(text) ? text : null
}

/** A tab label that names the work, not a default one like "1" or "zsh". */
export function namedTab(label: string | null): label is string {
  return !!label && label.trim() !== '' && !UNNAMED_TAB.test(label.trim())
}

/** What a pane's work is called: my name for the pane, else the tab's when it names the work. */
export function workName(pane: Pick<HerdrPaneInfo, 'paneLabel' | 'tabLabel'>): string | null {
  const label = pane.paneLabel?.trim()
  if (label && !UNNAMED_TAB.test(label)) return label
  return namedTab(pane.tabLabel) ? pane.tabLabel : null
}

/** A herdr tab as the trail names it, e.g. `herdr tab "popup"`. */
export function tabName(pane: Pick<HerdrPaneInfo, 'tabLabel' | 'tabId'>): string {
  return `herdr tab "${pane.tabLabel ?? pane.tabId}"`
}

export interface PaneState {
  info: HerdrPaneInfo
  status: HerdrPaneInfo['agentStatus']
}

/**
 * Keeps the latest of each input that makes up what I'm on: the frontmost
 * app, its window, the focused herdr pane, the Chrome tab and each repo's
 * branch. Code only, and it never writes anything.
 */
export class ContextTracker {
  private app: MacAppFocus | null = null
  private window: MacWindow | null = null
  /** When the window was last reported, for the day of a meeting. */
  private windowAt = 0
  /** The focused pane in each app that has panes. */
  private readonly focus = new Map<PaneHost, HerdrPaneInfo>()
  private chrome: ChromeTab | null = null
  private readonly branches = new Map<string, { branch: string; ts: number }>()
  /** The projects open in each IDE, by its bundle id. */
  private readonly ideProjects = new Map<string, IdeProject[]>()
  /** Every herdr pane seen, with its agent's latest status. */
  readonly panes = new Map<string, PaneState>()
  /** The latest summary of each Claude session, by session id. */
  private readonly sessions = new Map<string, ClaudeSession>()
  /** My GitHub login, from a pull request of mine. */
  private githubLogin: string | null = null

  constructor(
    private readonly tickets: TicketKeys,
    private readonly herdrBackend: () => HerdrBackend = () => 'tui'
  ) {}

  private isTerminal(bundleId: string): boolean {
    return terminalBundleIds(this.herdrBackend()).includes(bundleId)
  }

  /** Takes in one event. Returns true when it may change what I'm on. */
  apply(event: BoardEvent): boolean {
    const key = `${event.source}:${event.kind}`
    switch (key) {
      case 'mac:app-focus': {
        const app = payloadOf(MacAppFocus, event)
        if (!app || SYSTEM_BUNDLE_IDS.includes(app.bundleId)) return false
        this.app = app
        return true
      }
      case 'mac:window': {
        const window = payloadOf(MacWindow, event)
        if (!window || SYSTEM_BUNDLE_IDS.includes(window.bundleId)) return false
        this.window = window
        this.windowAt = event.ts
        return true
      }
      case 'herdr:focus': {
        const pane = payloadOf(HerdrFocus, event)
        if (!pane) return false
        this.focus.set(paneHost(pane.paneId), pane)
        this.notePane(pane, event.ts)
        return true
      }
      case 'herdr:agent-status': {
        const pane = payloadOf(HerdrAgentStatus, event)
        if (!pane) return false
        this.notePane(pane, event.ts)
        const host = paneHost(pane.paneId)
        const focused = this.focus.get(host)
        if (focused?.paneId === pane.paneId) this.focus.set(host, { ...focused, ...pane })
        return true
      }
      case 'herdr:tab-renamed': {
        const renamed = payloadOf(HerdrTabRenamed, event)
        if (!renamed) return false
        const sameTab = (pane: HerdrPaneInfo): boolean =>
          pane.workspaceId === renamed.workspaceId && pane.tabId === renamed.tabId
        for (const state of this.panes.values()) {
          if (sameTab(state.info)) state.info = { ...state.info, tabLabel: renamed.label }
        }
        for (const [host, focused] of this.focus) {
          if (sameTab(focused)) this.focus.set(host, { ...focused, tabLabel: renamed.label })
        }
        return true
      }
      case 'herdr:pane-closed': {
        const closed = payloadOf(HerdrPaneClosed, event)
        if (!closed) return false
        this.panes.delete(closed.paneId)
        const host = paneHost(closed.paneId)
        if (this.focus.get(host)?.paneId === closed.paneId) this.focus.delete(host)
        return true
      }
      case 'herdr:panes': {
        const list = payloadOf(HerdrPanes, event)
        if (!list) return false
        for (const [paneId] of this.panes)
          if (paneHost(paneId) === list.host) this.panes.delete(paneId)
        for (const pane of list.panes) this.notePane(pane, event.ts)
        return true
      }
      case 'claude:session': {
        const session = payloadOf(ClaudeSession, event)
        if (!session) return false
        this.sessions.set(session.sessionId, session)
        return [...this.focus.values()].some((pane) => pane.agentSessionId === session.sessionId)
      }
      case 'ide:projects': {
        const ide = payloadOf(IdeProjects, event)
        if (!ide) return false
        this.ideProjects.set(ide.bundleId, ide.projects)
        for (const project of ide.projects) {
          if (project.repoPath && project.branch) {
            this.noteBranch(project.repoPath, project.branch, event.ts)
          }
        }
        return this.app?.bundleId === ide.bundleId
      }
      case 'git:branch': {
        const git = payloadOf(GitBranch, event)
        if (!git) return false
        this.noteBranch(git.repoPath, git.branch, event.ts)
        return true
      }
      case 'github:pr': {
        const pr = payloadOf(GithubPr, event)
        if (pr?.isMine) this.githubLogin = pr.author
        return false
      }
      case 'chrome:tab': {
        const tab = payloadOf(ChromeTab, event)
        if (!tab) return false
        this.chrome = tab
        return true
      }
      default:
        return false
    }
  }

  /**
   * Is the pane's folder a checkout that panes in other herdr tabs use too
   * (e.g. the main clone, as opposed to a worktree of one tab)? Its branch is
   * then the same in every one of those tabs.
   */
  sharedCheckout(pane: HerdrPaneInfo): boolean {
    if (!pane.repoPath) return false
    for (const { info } of this.panes.values()) {
      const otherTab = info.workspaceId !== pane.workspaceId || info.tabId !== pane.tabId
      if (otherTab && info.repoPath === pane.repoPath) return true
    }
    return false
  }

  /** What the pane's Claude session works on, once its transcript was read. */
  sessionWork(pane: HerdrPaneInfo, sharedCheckout: boolean): SessionWork | null {
    const session = pane.agentSessionId ? this.sessions.get(pane.agentSessionId) : undefined
    return session
      ? sessionWork(pane, sharedCheckout, session, (repoPath) => this.branchOf(repoPath))
      : null
  }

  /** The latest summary of a Claude session. */
  session(sessionId: string): ClaudeSession | null {
    return this.sessions.get(sessionId) ?? null
  }

  /** The repo folder whose name is `name` (e.g. `acme-app`), among the repos seen. */
  repoNamed(name: string): string | null {
    for (const path of this.branches.keys()) if (folderName(path) === name) return path
    return null
  }

  /** The latest branch of a repo, as far as the inputs said. */
  branchOf(repoPath: string): string | null {
    return this.branches.get(repoPath)?.branch ?? null
  }

  /** What I'm on now; null until the frontmost app is known. */
  observe(settings: BoardSettings): Observation | null {
    const app = this.app
    if (!app) return null
    const ownWindow = this.window?.bundleId === app.bundleId ? this.window : null
    const title = settings.windowTitles && ownWindow && !ownWindow.private ? ownWindow.title : null
    const isTerminal = this.isTerminal(app.bundleId)
    const isChrome = CHROME_BUNDLE_IDS.includes(app.bundleId)
    const chrome = isChrome ? this.chrome : null
    const ignoredTitle = [title, chrome?.title].some((text) =>
      isIgnored(text, settings.ignoreTitlePatterns)
    )
    // The extension sends a tab whose title is ignored with no title at all.
    const ignoredTab = !!chrome && chrome.title.trim() === ''
    if (
      settings.ignoreApps.includes(app.bundleId) ||
      ownWindow?.private ||
      ignoredTitle ||
      ignoredTab
    ) {
      return PRIVATE
    }

    const pane = isTerminal
      ? (this.focus.get('herdr') ?? null)
      : T3_BUNDLE_IDS.includes(app.bundleId)
        ? (this.focus.get('t3') ?? null)
        : null
    const shared = !!pane && this.sharedCheckout(pane)
    const work = pane ? this.sessionWork(pane, shared) : null
    const folderRepo = this.repoFor(app.bundleId, pane, isChrome, title, settings.workApps)
    const repo = work?.repo ?? (work?.ignoreFolder ? null : folderRepo)
    // The folder of a shared checkout, when the session edits nothing else.
    const repoShared = shared && !!repo && repo.path === pane?.repoPath
    const branch = repo && !isDefaultBranch(repo.branch) ? repo.branch : null
    const branchKey = repo && !repoShared ? linkKey.branch(repo.path, repo.branch) : null
    const strongBranchKey = branch && branchKey ? branchKey : null
    const moreBranchKeys = (work?.strongBranchKeys ?? []).filter((key) => key !== strongBranchKey)
    const pr = chrome ? prUrlOf(chrome.url) : null
    const prNumber = pr ? null : (prNumberIn(chrome?.title) ?? prNumberIn(title))
    const tab = pane && namedTab(pane.tabLabel) ? pane.tabLabel : null
    const tickets = [
      repoShared ? null : repo?.branch,
      pane?.tabLabel,
      pane?.title,
      work?.title,
      title,
      chrome?.title,
      chrome?.url
    ].flatMap((text) => (text ? this.tickets.keysIn(text) : []))
    const meeting = meetingTitle(app.bundleId, title)
    const meetingKey = meeting ? linkKey.meeting(meeting, boardDay(this.windowAt)) : null
    const paneKey = pane ? linkKey.herdrPane(pane.paneId) : null
    const sessionKey = pane ? sessionKeyOf(pane) : null
    const strong = !!strongBranchKey || moreBranchKeys.length > 0

    const joinKeys = byStrength([
      ...(strongBranchKey ? [strongBranchKey] : []),
      ...moreBranchKeys,
      ...(pr ? [linkKey.pr(pr)] : []),
      ...tickets,
      ...(sessionKey ? [sessionKey] : []),
      ...(paneKey && tab && !strong && !sessionKey ? [paneKey] : []),
      ...(meetingKey ? [meetingKey] : [])
    ])
    const matchKeys = byStrength([
      ...joinKeys,
      ...(branchKey ? [branchKey] : []),
      ...(work?.branchKeys ?? []),
      ...(sessionKey ? [sessionKey] : []),
      ...(paneKey ? [paneKey] : []),
      ...(chrome ? [linkKey.url(chrome.url)] : [])
    ])
    const prAuthor = pr && chrome ? authorOfPrPage(chrome.title) : null
    const reviewing =
      !!prAuthor && !!this.githubLogin && prAuthor.toLowerCase() !== this.githubLogin.toLowerCase()
    const pageTitle = pr && chrome ? titleFromPrPage(chrome.title) : null
    const prTitle = pageTitle && reviewing ? `Review: ${pageTitle}` : pageTitle
    const firstTicket = tickets[0]?.slice('ticket:'.length) ?? null

    const context: Context = {
      app: { bundleId: app.bundleId, name: app.name },
      windowTitle: title,
      herdr: pane
        ? {
            workspace: pane.workspaceLabel ?? pane.workspaceId,
            tab: pane.tabLabel ?? pane.tabId,
            pane: pane.paneId,
            ...(pane.agentSessionId ? { session: pane.agentSessionId } : {})
          }
        : null,
      repo,
      chrome: chrome ? { url: chrome.url, title: chrome.title } : null,
      private: false
    }

    return {
      kind: 'me',
      sig: JSON.stringify([
        app.bundleId,
        pane?.paneId ?? null,
        pane?.agentSessionId ?? null,
        repo?.path ?? null,
        repo?.branch ?? null,
        chrome ? (pr ?? pageOf(chrome.url)) : null,
        tickets,
        prNumber,
        meetingKey
      ]),
      context,
      label: labelFor(app.name, {
        repo: repoShared ? null : repo,
        tab: cleanTitle(work?.title) ?? tab,
        pr,
        chrome,
        title,
        pane
      }),
      describe: meeting
        ? `in the meeting "${shorten(meeting, 60)}"`
        : describeFor(app.name, { branch, tab, pr, chrome, ticket: firstTicket }),
      matchKeys,
      joinKeys,
      branchKey: strongBranchKey ?? moreBranchKeys[0] ?? null,
      sessionKey,
      // With a session, its title and the repo it edits say more than a tab name.
      titleHint: work
        ? (work.title ??
          cleanTitle(pane?.title) ??
          (prTitle || null) ??
          (branch ? titleFromBranch(branch) : null) ??
          firstTicket ??
          (work.ignoreFolder && repo ? folderName(repo.path) : null) ??
          (pane ? workName(pane) : null))
        : (meeting ??
          (pane ? workName(pane) : null) ??
          (prTitle || null) ??
          (branch ? titleFromBranch(branch) : null) ??
          firstTicket),
      labelHint: meeting ? 'meeting' : strong || sessionKey ? 'development' : null,
      paneId: pane?.paneId ?? null,
      prNumber
    }
  }

  private notePane(pane: HerdrPaneInfo, ts: number): void {
    this.panes.set(pane.paneId, { info: pane, status: pane.agentStatus })
    if (pane.repoPath && pane.branch) this.noteBranch(pane.repoPath, pane.branch, ts)
  }

  private noteBranch(repoPath: string, branch: string, ts: number): void {
    const known = this.branches.get(repoPath)
    if (!known || known.ts <= ts) this.branches.set(repoPath, { branch, ts })
  }

  private repoFor(
    bundleId: string,
    pane: HerdrPaneInfo | null,
    isChrome: boolean,
    title: string | null,
    workApps: readonly string[]
  ): Context['repo'] {
    if (pane) {
      if (!pane.repoPath) return null
      const branch = this.branchOf(pane.repoPath) ?? pane.branch
      return branch ? { path: pane.repoPath, branch } : null
    }
    if (isChrome) return null
    const project = openProjectFor(this.ideProjects.get(bundleId) ?? [], title)
    if (project?.repoPath) {
      const branch = this.branchOf(project.repoPath) ?? project.branch
      if (branch) return { path: project.repoPath, branch }
    }
    // An editor names its project in the window title. A chat or mail app's title names a
    // channel or a person, which may share a repo's name, so it says nothing about a repo.
    if (!title || workApps.includes(bundleId)) return null
    const path = [...this.branches.keys()]
      .filter((each) => new RegExp(`\\b${escape(folderName(each))}\\b`).test(title))
      .sort((a, b) => folderName(b).length - folderName(a).length)[0]
    const branch = path ? this.branchOf(path) : null
    return path && branch ? { path, branch } : null
  }
}

/**
 * Which open IDE project the window is: the one whose folder, folder name or
 * project name the title shows, else the one brought to the front last. Many
 * worktrees share one project name, so a title often fits several.
 */
function openProjectFor(projects: IdeProject[], title: string | null): IdeProject | null {
  const withRepo = projects.filter((project) => project.repoPath)
  if (withRepo.length <= 1) return withRepo[0] ?? null
  const score = (project: IdeProject): number => {
    if (!title) return 0
    const home = homedir()
    const tilde = project.path.startsWith(home) ? `~${project.path.slice(home.length)}` : null
    const showsPath = (path: string): boolean =>
      new RegExp(`${escape(path)}(?![\\w.-])`).test(title)
    if (showsPath(project.path) || (tilde && showsPath(tilde))) return 3
    if (new RegExp(`\\b${escape(folderName(project.path))}\\b`).test(title)) return 2
    return new RegExp(`\\b${escape(project.name)}\\b`).test(title) ? 1 : 0
  }
  return [...withRepo].sort(
    (a, b) => score(b) - score(a) || (b.activatedAt ?? 0) - (a.activatedAt ?? 0)
  )[0]
}

interface LabelParts {
  repo: Context['repo']
  tab: string | null
  pr: string | null
  chrome: ChromeTab | null
  title: string | null
  pane: HerdrPaneInfo | null
}

function labelFor(app: string, parts: LabelParts): string {
  if (parts.repo) return `${app} · ${folderName(parts.repo.path)} @ ${parts.repo.branch}`
  if (parts.pane) return `${app} · ${parts.tab ?? 'herdr'}`
  if (parts.pr) return `${app} · PR ${prNumberOf(parts.pr)}`
  if (parts.chrome) return `${app} · ${shorten(parts.chrome.title || siteOf(parts.chrome.url), 60)}`
  if (parts.title) return `${app} · ${shorten(parts.title, 60)}`
  return app
}

function describeFor(
  app: string,
  parts: {
    branch: string | null
    tab: string | null
    pr: string | null
    chrome: ChromeTab | null
    ticket: string | null
  }
): string {
  if (parts.branch) return `in ${app} on ${parts.branch}`
  if (parts.tab) return `in herdr tab "${parts.tab}"`
  if (parts.pr) return `in ${app} on PR ${prNumberOf(parts.pr)}`
  if (parts.ticket) return `in ${app} on ${parts.ticket}`
  if (parts.chrome) return `in ${app} on ${siteOf(parts.chrome.url)}`
  return `in ${app}`
}

/** A page without its query and fragment, so a scroll or a filter is not a new page. */
function pageOf(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url
  }
}

/** `12` for a title that says "PR #12" or "Pull Request #12". */
function prNumberIn(text: string | null | undefined): string | null {
  return text ? (/\b(?:PR|pull request)\s*#(\d+)\b/i.exec(text)?.[1] ?? null) : null
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
