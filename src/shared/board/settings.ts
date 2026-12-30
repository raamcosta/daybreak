import { z } from 'zod'
import type { Context } from './model'

/** Apps whose time is "Private": password managers, Messages, WhatsApp, FaceTime. */
export const DEFAULT_IGNORE_APPS = [
  'com.1password.1password',
  'com.agilebits.onepassword7',
  'com.apple.Passwords',
  'com.apple.keychainaccess',
  'com.apple.MobileSMS',
  'net.whatsapp.WhatsApp',
  'com.apple.FaceTime'
]

/**
 * Apps whose time on no card is still work: chat, mail, the Board itself and
 * herdr. Time there that no card claims is "Work, not on a card", not unknown.
 */
export const DEFAULT_WORK_APPS = [
  'com.tinyspeck.slackmacgap',
  'com.rafaelcosta.daybreak',
  'dev.herdr.app',
  'com.t3tools.t3code',
  'com.microsoft.teams2',
  'com.microsoft.teams',
  'com.microsoft.Outlook'
]

/** Is time in this context work, when no card claims it? herdr in a terminal counts as herdr. */
export function isWorkContext(
  context: Context | null | undefined,
  workApps: readonly string[]
): boolean {
  if (!context) return false
  if (context.herdr) return true
  return !!context.app && workApps.includes(context.app.bundleId)
}

/**
 * Claude Code names an MCP tool `mcp__<server>__<tool>`, and the server's name
 * depends on how it was installed. These cover the usual ways.
 */
export const DEFAULT_SLACK_TOOL_PREFIXES = [
  'mcp__plugin_slack_slack__', // the Slack plugin
  'mcp__claude_ai_Slack__' // the claude.ai connector
]
export const DEFAULT_JIRA_TOOL_PREFIXES = [
  'mcp__atlassian__', // Atlassian's MCP server, added as `atlassian`
  'mcp__plugin_atlassian_atlassian__', // the Atlassian plugin
  'mcp__claude_ai_Atlassian__' // the claude.ai connector
]
const ToolPrefix = z.string().regex(/^mcp__[\w-]+__$/)

/** Stored in the Board's database. Every field has a default. */
export const BoardSettings = z.object({
  enabled: z.boolean().default(true),
  /** Needs the Accessibility permission, so off until I turn it on. */
  windowTitles: z.boolean().default(false),
  /** Repo folders to watch for branch changes, besides the ones the Board sees. */
  watchedRepos: z.array(z.string()).default([]),
  /**
   * Repo folders whose Claude Code sessions Claude sees only by repo name: no
   * title, messages, branch or files. Talk about Daybreak itself in a session
   * is me working on the app, never something for the board to act on.
   */
  privateSessionRepos: z.array(z.string()).default([]),
  /** Bundle ids. */
  ignoreApps: z.array(z.string()).default(DEFAULT_IGNORE_APPS),
  /** Bundle ids. */
  workApps: z.array(z.string()).default(DEFAULT_WORK_APPS),
  /** Regular expressions tested on window titles and tab titles. */
  ignoreTitlePatterns: z.array(z.string()).default([]),
  /**
   * Jira project keys (`ABC` in `ABC-123`). Only text like `ABC-123` with
   * one of these, or one learned from Jira and my branches, is a ticket key.
   */
  ticketPrefixes: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/)).default([]),
  /** Slack user group ids (`S…`) I belong to; a mention of one may be meant for me. */
  slackGroups: z.array(z.string().regex(/^S[A-Z0-9]+$/)).default([]),
  /** Where the Slack poll's tools come from: the start of their names. */
  slackToolPrefixes: z.array(ToolPrefix).default(DEFAULT_SLACK_TOOL_PREFIXES),
  /** Where the Jira poll's tools come from: the start of their names. */
  jiraToolPrefixes: z.array(ToolPrefix).default(DEFAULT_JIRA_TOOL_PREFIXES),
  pollMinutes: z
    .object({
      github: z.number().int().min(1).default(3),
      slack: z.number().int().min(1).default(5),
      jira: z.number().int().min(1).default(15)
    })
    .default({ github: 3, slack: 5, jira: 15 }),
  /** Switches shorter than this fold into the span around them. */
  foldSeconds: z.number().int().min(0).default(30),
  /** Time on something new before its card becomes Focused. */
  focusSeconds: z.number().int().min(0).default(90),
  /** No input for this long counts as away. */
  awayMinutes: z.number().int().min(1).default(5),
  /** The Chrome extension sends it with each tab change. Empty: Chrome is not set up. */
  chromeToken: z.string().default(''),
  /** The port on 127.0.0.1 where Daybreak listens for the Chrome extension. */
  chromePort: z.number().int().min(1024).max(65535).default(47613),
  /**
   * The folder of Markdown daily notes (`<folder>/<Month>/<DD-MM-YY>.md`) the
   * journal input reads today's goals from. Empty: the journal is not set up.
   */
  journalFolder: z.string().default(''),
  /** Pause tracking: every input stops until I resume. */
  paused: z.boolean().default(false)
})
export type BoardSettings = z.infer<typeof BoardSettings>

/**
 * Only the fields given. Built without the defaults: zod's `.partial()` keeps
 * them, so a change of one field would put every other field back to its default.
 */
export const BoardSettingsPatch = z
  .object(
    Object.fromEntries(
      Object.entries(BoardSettings.shape).map(([key, field]) => [
        key,
        (field instanceof z.ZodDefault ? field.unwrap() : field).optional()
      ])
    )
  )
  .strict() as unknown as ReturnType<typeof BoardSettings.partial>
export type BoardSettingsPatch = z.infer<typeof BoardSettingsPatch>

export const DEFAULT_BOARD_SETTINGS: BoardSettings = BoardSettings.parse({})
