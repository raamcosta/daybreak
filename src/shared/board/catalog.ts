import { z } from 'zod'

/**
 * Every event kind an input may emit, with its payload. Inputs emit only these,
 * and the engine reads only these, so the two never have to agree on anything
 * else. Add a kind here before an input emits it.
 *
 * Keys to attach (see `keys.ts`) are listed next to each kind.
 */

// ---------- mac (the Swift helper) ----------

/** The frontmost app changed. Keys: none. */
export const MacAppFocus = z.object({
  bundleId: z.string(),
  name: z.string(),
  pid: z.number().int()
})

/**
 * The focused window or its title changed, in the frontmost app. `title` is
 * null without the Accessibility permission, or when the app is ignored
 * (`private` is then true). Keys: `ticket:` keys found in the title.
 */
export const MacWindow = z.object({
  bundleId: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  private: z.boolean()
})

/** The helper started, or the permission changed. Keys: none. */
export const MacHelperStatus = z.object({
  accessibility: z.boolean()
})

// ---------- herdr ----------

const AgentStatus = z.enum(['idle', 'working', 'blocked', 'done', 'unknown'])

/**
 * The app a pane is in. T3 Code threads come as panes too, with ids that start
 * with `t3:`, so the Board treats both alike and can tell them apart.
 */
export const PaneHost = z.enum(['herdr', 't3'])
export type PaneHost = z.infer<typeof PaneHost>

export const T3_ID_PREFIX = 't3:'

export function paneHost(id: string): PaneHost {
  return id.startsWith(T3_ID_PREFIX) ? 't3' : 'herdr'
}

/** What a herdr pane is, as far as the board cares. */
export const HerdrPaneInfo = z.object({
  workspaceId: z.string(),
  workspaceLabel: z.string().nullable(),
  tabId: z.string(),
  tabLabel: z.string().nullable(),
  paneId: z.string(),
  /** The name I gave the pane in herdr. Older events have none. */
  paneLabel: z.string().nullable().default(null),
  /** The folder of the program in the pane (herdr's `foreground_cwd`, else `cwd`). */
  cwd: z.string().nullable(),
  /** The git branch of `cwd`, when it is a repo. */
  repoPath: z.string().nullable(),
  branch: z.string().nullable(),
  /** e.g. `claude`, when an agent runs in the pane. */
  agent: z.string().nullable(),
  agentStatus: AgentStatus.nullable(),
  /** The terminal title, e.g. "✳ Daily rituals approval app". */
  title: z.string().nullable(),
  /** The agent's session id, e.g. the Claude Code session uuid. */
  agentSessionId: z.string().nullable()
})

/**
 * The focused workspace, tab or pane changed (also sent once on start and after
 * a reconnect). The payload is the newly focused pane.
 * Keys: `herdr-pane:<paneId>`, `branch:` when known, `ticket:` keys in the tab label or title.
 */
export const HerdrFocus = HerdrPaneInfo

/**
 * An agent's status changed in a pane.
 * Keys: as for `focus`.
 */
export const HerdrAgentStatus = HerdrPaneInfo.extend({
  previous: AgentStatus.nullable()
})

/** A tab was renamed. Keys: `ticket:` keys in the new label. */
export const HerdrTabRenamed = z.object({
  workspaceId: z.string(),
  tabId: z.string(),
  label: z.string()
})

/** A pane closed. Keys: `herdr-pane:<paneId>`. */
export const HerdrPaneClosed = z.object({
  workspaceId: z.string(),
  tabId: z.string(),
  paneId: z.string()
})

/**
 * Every pane herdr has, sent on start, after each reconnect and when a pane
 * opens. Without it the engine only knows the panes that sent something, so
 * it can't tell that a checkout is shared by other tabs. Keys: none.
 */
export const HerdrPanes = z.object({
  panes: z.array(HerdrPaneInfo),
  /** Which app's panes these are: each sends its own list, which replaces only its own. */
  host: PaneHost.default('herdr')
})

// ---------- git ----------

/** A watched repo's branch changed (its `.git/HEAD`). Keys: `branch:`, `ticket:` keys in the branch name. */
export const GitBranch = z.object({
  repoPath: z.string(),
  repoName: z.string(),
  branch: z.string(),
  previous: z.string().nullable()
})

// ---------- chrome (the extension) ----------

/**
 * The active tab of the focused Chrome window changed, or its URL or title
 * changed. Never sent for incognito windows.
 * Keys: `url:<url>`, `pr:<url>` for GitHub pull request pages, `ticket:` keys in the URL or title.
 */
export const ChromeTab = z.object({
  tabId: z.number().int(),
  windowId: z.number().int(),
  url: z.string(),
  title: z.string()
})

// ---------- github ----------

const PrBase = z.object({
  url: z.string(),
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  branch: z.string()
})

/**
 * The state of a pull request I'm involved in: one of mine, or one where a
 * review is asked of me. Sent when anything in it changes since the last poll.
 * Keys: `pr:<url>`, `ticket:` keys in the title and branch, `branch:` when the
 * repo is a known local repo.
 */
export const GithubPr = PrBase.extend({
  isMine: z.boolean(),
  state: z.enum(['open', 'merged', 'closed']),
  draft: z.boolean(),
  reviewAskedOfMe: z.boolean(),
  /** The overall review state for my PRs. */
  reviewState: z.enum(['approved', 'changes_requested', 'pending', 'none']),
  ci: z.enum(['passing', 'failing', 'pending', 'none']),
  /** People asked to review, by login. */
  reviewers: z.array(z.string()),
  updatedAt: z.string()
})

// ---------- slack ----------

/**
 * A message that involves me: in a DM or group DM, a mention, a reply in a
 * thread I'm in, or a note I sent myself.
 * Keys: `slack:<permalink of the thread root, else of the message>`, `ticket:` keys in the text.
 */
export const SlackMessage = z.object({
  channelId: z.string(),
  channelName: z.string().nullable(),
  author: z.string(),
  authorIsMe: z.boolean(),
  isDm: z.boolean(),
  /** A DM with more than one other person. Missing in messages from before it was added. */
  isGroupDm: z.boolean().optional(),
  /**
   * How many people are in a group DM, me included; null when not known. A
   * bad count only loses the count, never the message.
   */
  groupSize: z.number().int().positive().nullable().optional().catch(null),
  /** A message I sent to myself. */
  isSelfNote: z.boolean(),
  mentionsMe: z.boolean(),
  /** Mentions a Slack group I'm in. Missing in messages from before it was added. */
  mentionsMyGroup: z.boolean().optional(),
  text: z.string(),
  /** Slack's message ts, e.g. "1764150000.123456". */
  ts: z.string(),
  threadTs: z.string().nullable(),
  permalink: z.string().nullable()
})

// ---------- jira ----------

/** An issue assigned to me changed. Keys: `ticket:<key>`. */
export const JiraIssue = z.object({
  key: z.string(),
  summary: z.string(),
  status: z.string(),
  statusCategory: z.enum(['todo', 'in_progress', 'done']),
  url: z.string(),
  updatedAt: z.string(),
  /**
   * Its parent: the epic for a story or task, the story for a sub-task.
   * Older events and answers that lack it have none.
   */
  parent: z
    .object({ key: z.string(), summary: z.string(), type: z.string().nullable().default(null) })
    .nullable()
    .default(null)
})

// ---------- journal ----------

/** Today's `# Daily Goals` section, sent on start and whenever the note changes. Keys: none. */
export const JournalGoals = z.object({
  date: z.string(),
  filePath: z.string(),
  /** One entry per top-level bullet, without the bullet marker. */
  goals: z.array(z.string()),
  /** The indented bullets under each goal, by the goal's text: its parts, in my words. */
  points: z.record(z.string(), z.array(z.string())).default({})
})

// ---------- claude (Claude Code sessions) ----------

/** A repo a Claude session works in, from its recent tool calls. */
export const ClaudeSessionRepo = z.object({
  repoPath: z.string(),
  /** Its branch now; null when detached or unreadable. */
  branch: z.string().nullable(),
  /** Files it wrote or edited there, among the recent tool calls. */
  edits: z.number().int(),
  /** Other recent tool calls there: reads, searches, commands run in it. */
  touches: z.number().int(),
  lastAt: z.number().int()
})

/**
 * What a Claude Code session in a herdr pane is about, read from its
 * transcript. Sent when it changes. `repos` comes first by work done there,
 * so a session in the main checkout that edits another repo shows that repo.
 * Keys: `claude-session:<id>`, `branch:` keys of the repos it edits, `ticket:`
 * keys in its title.
 */
export const ClaudeSession = z.object({
  sessionId: z.string(),
  /** The title I gave the session, else Claude Code's own title for it. */
  title: z.string().nullable(),
  /** My last few messages in it, oldest first, cut short. */
  prompts: z.array(z.string()),
  /** The folder the session runs in. */
  cwd: z.string().nullable(),
  repos: z.array(ClaudeSessionRepo),
  /** Link keys of the Slack threads, PRs and tickets I linked in my messages. */
  links: z.array(z.string()).default([]),
  /** Where it last ran, e.g. `cli` or `t3-code`, when the transcript says. */
  entrypoint: z.string().nullable().default(null),
  /** When the session last wrote to its transcript. */
  updatedAt: z.number().int()
})

// ---------- ide ----------

/** One project open in a JetBrains IDE (Android Studio, IntelliJ…). */
export const IdeProject = z.object({
  /** The project name the IDE shows, e.g. `AcmeApp`. */
  name: z.string(),
  path: z.string(),
  /** The repo the project is in, and its branch when read. */
  repoPath: z.string().nullable(),
  branch: z.string().nullable(),
  /** The window title the IDE last saved for it. */
  frameTitle: z.string().nullable(),
  /** When its window was last brought to the front (ms). */
  activatedAt: z.number().nullable()
})

/**
 * The projects open in one IDE, sent on start and when they change. The
 * window title often names only the project, not its folder, so this is how
 * time in the IDE finds its repo and branch. Keys: none.
 */
export const IdeProjects = z.object({
  bundleId: z.string(),
  app: z.string(),
  projects: z.array(IdeProject)
})

// ---------- calendar ----------

/** One event on a calendar, the same whichever source read it. */
export const CalendarEvent = z.object({
  /** Stable for this occurrence of the event. */
  id: z.string(),
  /** Empty when `private`. */
  title: z.string(),
  start: z.number().int(),
  end: z.number().int(),
  allDay: z.boolean(),
  /** How the event shows my time ("show as"). */
  availability: z.enum(['busy', 'free', 'tentative', 'unavailable', 'unknown']),
  cancelled: z.boolean(),
  /** My answer to the invite; null when the event has no attendees. */
  myResponse: z.enum(['accepted', 'declined', 'tentative', 'pending', 'unknown']).nullable(),
  /** Null when `private` or unknown. */
  organizer: z.string().nullable(),
  organizedByMe: z.boolean(),
  attendees: z.number().int(),
  /** The kind of online meeting link it has, if any. Never the link itself. */
  meetingLink: z.enum(['teams', 'zoom', 'meet', 'webex', 'other']).nullable(),
  /** Its title matches an ignore pattern: time only, never shown to Claude. */
  private: z.boolean()
})

/**
 * Every event on today's calendars, sent on start and whenever they change.
 * Keys: `meeting:` keys of the events that count as meetings (not all-day,
 * cancelled, declined, free or tentative, and not private), so time in one
 * joins the card of the same meeting's Teams window.
 */
export const CalendarAgenda = z.object({
  /** `YYYY-MM-DD`. */
  day: z.string(),
  /** Which source read it, e.g. `eventkit` (the Calendar app's accounts). */
  from: z.string(),
  /** How many calendars the source can read. */
  calendars: z.number().int(),
  events: z.array(CalendarEvent)
})

// ---------- power ----------

/** The calendar meeting a `power` event says I'm in. `title` and `key` are null for a private one. */
export const PowerMeeting = z.object({
  title: z.string().nullable(),
  key: z.string().nullable()
})

/** The payload of every `power` event. */
export const PowerChange = z.object({
  reason: z.string(),
  /** Set on `active` while I give no input but a calendar meeting is on. */
  meeting: PowerMeeting.optional()
})

// ---------- the catalog ----------

export const EVENT_CATALOG = {
  mac: { 'app-focus': MacAppFocus, window: MacWindow, 'helper-status': MacHelperStatus },
  herdr: {
    focus: HerdrFocus,
    'agent-status': HerdrAgentStatus,
    'tab-renamed': HerdrTabRenamed,
    'pane-closed': HerdrPaneClosed,
    panes: HerdrPanes
  },
  git: { branch: GitBranch },
  chrome: { tab: ChromeTab },
  github: { pr: GithubPr },
  slack: { message: SlackMessage },
  jira: { issue: JiraIssue },
  journal: { goals: JournalGoals },
  claude: { session: ClaudeSession },
  ide: { projects: IdeProjects },
  calendar: { agenda: CalendarAgenda }
} as const

export type MacAppFocus = z.infer<typeof MacAppFocus>
export type MacWindow = z.infer<typeof MacWindow>
export type MacHelperStatus = z.infer<typeof MacHelperStatus>
export type HerdrPaneInfo = z.infer<typeof HerdrPaneInfo>
export type HerdrFocus = z.infer<typeof HerdrFocus>
export type HerdrAgentStatus = z.infer<typeof HerdrAgentStatus>
export type HerdrTabRenamed = z.infer<typeof HerdrTabRenamed>
export type HerdrPaneClosed = z.infer<typeof HerdrPaneClosed>
export type HerdrPanes = z.infer<typeof HerdrPanes>
export type GitBranch = z.infer<typeof GitBranch>
export type ChromeTab = z.infer<typeof ChromeTab>
export type GithubPr = z.infer<typeof GithubPr>
export type SlackMessage = z.infer<typeof SlackMessage>
export type JiraIssue = z.infer<typeof JiraIssue>
export type JournalGoals = z.infer<typeof JournalGoals>
export type ClaudeSessionRepo = z.infer<typeof ClaudeSessionRepo>
export type ClaudeSession = z.infer<typeof ClaudeSession>
export type IdeProject = z.infer<typeof IdeProject>
export type IdeProjects = z.infer<typeof IdeProjects>
export type CalendarEvent = z.infer<typeof CalendarEvent>
export type CalendarAgenda = z.infer<typeof CalendarAgenda>
export type PowerMeeting = z.infer<typeof PowerMeeting>
export type PowerChange = z.infer<typeof PowerChange>
