import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { JiraIssue, boardDay, dayRange, linkKey } from '@shared/board'
import type { CollectorFactory } from '..'
import {
  Poller,
  StateFile,
  localMinute,
  runClaudePoll,
  runDetail,
  stateFilePath,
  toolNames,
  type ClaudePollDeps,
  type PollContext,
  type PollResult
} from '../poller'

export const JIRA_TOOLS = ['getAccessibleAtlassianResources', 'searchJiraIssuesUsingJql']

/** Each poll looks a little before the last one; JQL dates are in minutes. */
const OVERLAP_MS = 5 * 60 * 1000
/** Enough for every ticket on the board, and short enough for one JQL query. */
const MAX_LINKED = 50
/** An issue not seen for this long is forgotten. */
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000

const JiraState = z.object({
  /** Issue key to a hash of what was emitted, and when it was last seen. */
  issues: z.record(z.string(), z.object({ hash: z.string(), seenAt: z.number() })).default({}),
  lastPollAt: z.number().nullable().default(null),
  /** Learned on the first poll, so later ones skip looking up the site. */
  cloudId: z.string().nullable().default(null)
})

const CATEGORY_NAMES: Record<string, string> = {
  new: 'todo',
  indeterminate: 'in_progress',
  'to do': 'todo',
  'in progress': 'in_progress'
}

/** Takes Jira's own category keys too, in case the model copies them. */
const AnswerIssue = JiraIssue.extend({
  statusCategory: z.preprocess(
    (value) => (typeof value === 'string' ? (CATEGORY_NAMES[value.toLowerCase()] ?? value) : value),
    JiraIssue.shape.statusCategory
  )
})

const JiraAnswer = z.object({
  cloudId: z.string().nullable().optional(),
  issues: z.array(z.unknown())
})

export interface JiraDeps extends Omit<ClaudePollDeps, 'clock' | 'signal'> {
  dataDir: string
}

/**
 * Jira: issues assigned to me that changed since the last poll (on the first
 * poll of the day, every one not done), and the tickets on the board's open
 * cards: those it never saw, and those that changed. Found by Haiku with the
 * Atlassian search tool only. Emits `jira/issue` when the summary, status,
 * category or parent (the epic) changed.
 */
export function createJiraCollector(deps: JiraDeps): Poller {
  const state = new StateFile(stateFilePath(deps.dataDir, 'jira'), JiraState)

  const poll = async (ctx: PollContext): Promise<PollResult> => {
    const startedAt = ctx.clock.now()
    const before = await state.read()
    const startOfDay = dayRange(boardDay(startedAt)).start
    const firstToday = before.lastPollAt === null || before.lastPollAt < startOfDay
    const since = firstToday ? startOfDay : (before.lastPollAt ?? startOfDay) - OVERLAP_MS
    const linked = [
      ...new Set(
        ctx
          .openCardLinks()
          .filter((key) => key.startsWith('ticket:'))
          .map((key) => key.slice('ticket:'.length))
      )
    ].slice(0, MAX_LINKED)
    const unseen = linked.filter((key) => !before.issues[key])

    const answer = await runClaudePoll(
      { ...deps, clock: ctx.clock, signal: ctx.signal, log: ctx.log },
      {
        kind: 'jira',
        prompt: jiraPrompt({ since, cloudId: before.cloudId, firstToday, linked, unseen }),
        tools: toolNames(ctx.settings.jiraToolPrefixes, JIRA_TOOLS),
        schema: JiraAnswer,
        cwd: join(deps.dataDir, 'pollers', 'run')
      }
    )

    const issues = Object.fromEntries(
      Object.entries(before.issues).filter(([, entry]) => startedAt - entry.seenAt < REMEMBER_MS)
    )
    let changed = 0
    let bad = 0
    for (const item of answer.data.issues) {
      const parsed = AnswerIssue.safeParse(item)
      if (!parsed.success) {
        bad++
        continue
      }
      const issue: JiraIssue = parsed.data
      const hash = hashOf(issue)
      const known = issues[issue.key]
      issues[issue.key] = { hash, seenAt: startedAt }
      if (known?.hash === hash) continue
      changed++
      const updated = Date.parse(issue.updatedAt)
      ctx.emit({
        id: `jira:${issue.key}:${hash}`,
        source: 'jira',
        kind: 'issue',
        ts: Number.isFinite(updated) ? updated : startedAt,
        payload: issue,
        keys: [linkKey.ticket(issue.key)]
      })
    }
    if (bad > 0) ctx.log.warn(`Dropped ${bad} issues that were not in the expected shape`)
    await state.write({
      issues,
      lastPollAt: startedAt,
      cloudId: answer.data.cloudId || before.cloudId
    })
    const found = changed > 0 ? `${changed} changed` : 'nothing new'
    return { detail: [found, runDetail(answer)].filter(Boolean).join(' · ') }
  }

  return new Poller({
    id: 'jira',
    label: 'Jira',
    minutes: (settings) => settings.pollMinutes.jira,
    poll
  })
}

export const jiraCollector: CollectorFactory = (env) =>
  createJiraCollector({ dataDir: env.dataDir, host: env.polls })

/** `updatedAt` is left out: a comment alone changes nothing the board reads. */
function hashOf(issue: JiraIssue): string {
  return createHash('sha256')
    .update(JSON.stringify({ ...issue, updatedAt: undefined }))
    .digest('hex')
    .slice(0, 16)
}

export interface JiraQuery {
  /** In ms. */
  since: number
  /** Null until the first poll found it. */
  cloudId: string | null
  /** The first poll of the day also takes my issues that didn't change but aren't done. */
  firstToday: boolean
  /** Ticket keys on the open cards. */
  linked: string[]
  /** The linked keys never seen, asked about whatever their date. */
  unseen: string[]
}

/** The fixed prompt, with the queries for this poll. */
export function jiraPrompt(query: JiraQuery): string {
  const { since, cloudId, firstToday, linked, unseen } = query
  const at = `"${localMinute(since)}"`
  const mine = firstToday
    ? `assignee = currentUser() AND (updated >= ${at} OR statusCategory != Done)`
    : `assignee = currentUser() AND updated >= ${at}`
  const search = (jql: string): string =>
    `Call \`searchJiraIssuesUsingJql\` with \`cloudId: CLOUD\`, \`jql: ${jql} ORDER BY updated ASC\`, \`fields: ["summary","status","updated","parent"]\`, \`maxResults: 100\`. Follow \`nextPageToken\` until \`isLast\`, at most 3 pages.`
  const linkedStep =
    linked.length === 0
      ? ''
      : `
3. ${search(
          `key in (${linked.join(', ')}) AND (updated >= ${at}${unseen.length ? ` OR key in (${unseen.join(', ')})` : ''})`
        )} If the search fails because a key does not exist, take the keys the error names out of both lists and search once more.`
  const site = cloudId
    ? `1. The Atlassian site's cloudId is \`${cloudId}\`. Below it is CLOUD.`
    : '1. Find the Atlassian site: call `getAccessibleAtlassianResources` once and take the `id` of the Jira site (if there are several, the first one). Below it is CLOUD.'
  return `List Jira issues: mine that changed recently${linked.length ? ', and the ones I name' : ''}. Only read: never comment, edit, transition or change anything.

${site}
2. ${search(mine)}${linkedStep}

Load the tools with ToolSearch first. Their names end in \`getAccessibleAtlassianResources\` and \`searchJiraIssuesUsingJql\`; use the ones you have.

Answer with JSON only, no other text, in this shape:
{"cloudId":"CLOUD","issues":[{"key":"ABC-1234","summary":"…","status":"In Progress","statusCategory":"in_progress","url":"https://<site>/browse/ABC-1234","updatedAt":"2026-11-26T10:12:00.000+0000","parent":{"key":"ABC-1100","summary":"…","type":"Epic"}}]}

- \`statusCategory\`: from the status category's key: \`new\` is "todo", \`indeterminate\` is "in_progress", \`done\` is "done".
- \`parent\`: the issue's \`parent\` field (its epic, or a sub-task's story): its key, summary and issue type name. null when it has none.
- Use the exact keys, statuses and dates the search gives. Never make one up.
- Put the issues of every search in one \`issues\` list, each issue once.
- No issues: {"cloudId":"CLOUD","issues":[]}.`
}
