import { join } from 'node:path'
import { z } from 'zod'
import { SlackMessage, boardDay, dayRange, linkKey, ticketKeysIn } from '@shared/board'
import type { CollectorFactory } from '..'
import {
  Poller,
  StateFile,
  runClaudePoll,
  runDetail,
  localMinute,
  stateFilePath,
  toolNames,
  type ClaudePollDeps,
  type PollContext,
  type PollResult
} from '../poller'

export const SLACK_SEARCH_TOOL = 'slack_search_public_and_private'
export const SLACK_READ_THREAD_TOOL = 'slack_read_thread'
export const SLACK_READ_CHANNEL_TOOL = 'slack_read_channel'

/** At most this many threads on the board are read in full per poll, newest first. */
export const MAX_THREADS = 10
/** Threads older than this are not read again: a conversation that old is settled or stale. */
const THREAD_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

/** Each poll looks a little before the last one, so a message sent during a poll isn't missed. */
const OVERLAP_MS = 2 * 60 * 1000
/** Emitted messages are remembered this long, which covers any overlap. */
const REMEMBER_MS = 2 * 24 * 60 * 60 * 1000

const SlackState = z.object({
  /** `<channelId>:<ts>` to when it was emitted. */
  emitted: z.record(z.string(), z.number()).default({}),
  /** When the last poll that worked started. */
  lastPollAt: z.number().nullable().default(null)
})

/** Bad entries are dropped one by one, so one odd message doesn't lose the rest. */
const SlackAnswer = z.object({ messages: z.array(z.unknown()) })

export interface SlackDeps extends Omit<ClaudePollDeps, 'clock' | 'signal'> {
  dataDir: string
}

/**
 * Slack: today's messages that involve me, found by Haiku with the Slack
 * search tool only. Emits each message once (by channel and ts).
 */
export function createSlackCollector(deps: SlackDeps): Poller {
  const state = new StateFile(stateFilePath(deps.dataDir, 'slack'), SlackState)

  const poll = async (ctx: PollContext): Promise<PollResult> => {
    const startedAt = ctx.clock.now()
    const before = await state.read()
    const startOfDay = dayRange(boardDay(startedAt)).start
    const since = Math.max(startOfDay, (before.lastPollAt ?? 0) - OVERLAP_MS)
    const threads = threadsToRead(ctx.openCardLinks(), startedAt)

    const answer = await runClaudePoll(
      { ...deps, clock: ctx.clock, signal: ctx.signal, log: ctx.log },
      {
        kind: 'slack',
        prompt: slackPrompt(since, ctx.settings.slackGroups, threads),
        tools: toolNames(ctx.settings.slackToolPrefixes, [
          SLACK_SEARCH_TOOL,
          ...(threads.length > 0 ? [SLACK_READ_THREAD_TOOL, SLACK_READ_CHANNEL_TOOL] : [])
        ]),
        schema: SlackAnswer,
        cwd: join(deps.dataDir, 'pollers', 'run')
      }
    )

    const emitted = Object.fromEntries(
      Object.entries(before.emitted).filter(([, at]) => startedAt - at < REMEMBER_MS)
    )
    let fresh = 0
    let bad = 0
    for (const item of answer.data.messages) {
      const parsed = SlackMessage.safeParse(item)
      if (!parsed.success) {
        bad++
        continue
      }
      const message = withGroupMention(parsed.data, ctx.settings.slackGroups)
      const threadOf = threadOfItem(item, threads)
      const ownKeys = slackKeys(message)
      // A DM message after an ask has its own link; read for the ask, it is sent again under the ask's.
      const copy = !!threadOf && !ownKeys.includes(threadOf.key)
      const id = `${message.channelId}:${message.ts}${copy && threadOf ? `~${threadOf.ts}` : ''}`
      if (emitted[id] !== undefined) continue
      emitted[id] = startedAt
      fresh++
      ctx.emit({
        id: `slack:${id}`,
        source: 'slack',
        kind: 'message',
        ts: tsToMs(message.ts) ?? startedAt,
        payload: message,
        keys: copy && threadOf ? [threadOf.key, ...ticketKeysIn(message.text)] : ownKeys
      })
    }
    if (bad > 0) ctx.log.warn(`Dropped ${bad} messages that were not in the expected shape`)
    await state.write({ emitted, lastPollAt: startedAt })
    const found = fresh > 0 ? `${fresh} new` : 'nothing new'
    return { detail: [found, runDetail(answer)].filter(Boolean).join(' · ') }
  }

  return new Poller({
    id: 'slack',
    label: 'Slack',
    minutes: (settings) => settings.pollMinutes.slack,
    poll
  })
}

export const slackCollector: CollectorFactory = (env) =>
  createSlackCollector({ dataDir: env.dataDir, host: env.polls })

/** A thread on the board to read in full: its key, channel and root ts. */
export interface ThreadToRead {
  key: string
  channelId: string
  ts: string
}

/** The Slack threads of open cards, newest first, so a conclusion reached without me shows up. */
export function threadsToRead(links: string[], now: number): ThreadToRead[] {
  const found = new Map<string, ThreadToRead & { at: number }>()
  for (const key of links) {
    if (!key.startsWith('slack:')) continue
    const match = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:[?#]|$)/.exec(key)
    if (!match) continue
    const at = Number(match[2]) * 1000
    if (now - at > THREAD_MAX_AGE_MS) continue
    found.set(key, { key, channelId: match[1], ts: `${match[2]}.${match[3]}`, at })
  }
  return [...found.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_THREADS)
    .map(({ key, channelId, ts }) => ({ key, channelId, ts }))
}

/** The thread a message was read from, when it is one we asked for. Never one Claude made up. */
function threadOfItem(item: unknown, threads: ThreadToRead[]): ThreadToRead | null {
  const threadOf =
    item && typeof item === 'object' && 'threadOf' in item
      ? (item as { threadOf: unknown }).threadOf
      : null
  if (typeof threadOf !== 'string') return null
  return threads.find((thread) => thread.key === `slack:${threadOf}`) ?? null
}

/**
 * The prompt. `since` is in ms; `groups` are the Slack group ids I'm in;
 * `threads` are the board's threads to read in full.
 */
export function slackPrompt(
  since: number,
  groups: string[] = [],
  threads: ThreadToRead[] = []
): string {
  const after = String(Math.floor(since / 1000))
  const groupSearches = groups
    .map((group, index) => `\n${6 + index}. query \`<@${group}>\`: mentions of a group I'm in.`)
    .join('')
  const threadList = threads
    .map(
      (thread) =>
        `- \`${thread.key.slice('slack:'.length)}\`: channel_id \`${thread.channelId}\`, message_ts \`${thread.ts}\``
    )
    .join('\n')
  const threadPart =
    threads.length === 0
      ? ''
      : `

Then read these conversations in full, every message by anyone, so I can see how each ended. For each, use \`slack_read_thread\` with its channel_id and message_ts (\`limit: 50\`, \`response_format: "concise"\`). If it has no replies and the channel id starts with D (a DM), use \`slack_read_channel\` with that channel_id and \`oldest\` set to its message_ts (\`limit: 30\`) instead. Give each of these messages \`"threadOf"\` with the link it was read for (exactly as below), and include it even if a search found it too.
${threadList}`
  return `Find the Slack messages since ${localMinute(since)} (Unix time ${after}) that involve me. Only read: never send, react or change anything.

Use the tool \`slack_search_public_and_private\` (load it with ToolSearch first). Its description gives my Slack user id; below it is ME. Pass \`after: "${after}"\`, \`sort: "timestamp"\`, \`sort_dir: "asc"\`, \`limit: 20\`, \`include_bots: false\`, \`include_context: false\`, and follow \`cursor\` until there are no more pages, at most 3 pages per search. Run these searches:
1. query \`to:me\`, \`channel_types: "im,mpim"\`: messages in my DMs and group DMs.
2. query \`<@ME>\`: mentions of me.
3. query \`from:<@ME> is:thread\`: my replies in threads.
4. query \`in:<@ME> from:<@ME>\`: notes I sent to myself.
5. query \`from:<@ME>\`, \`channel_types: "im,mpim"\`: what I wrote in my DMs and group DMs.${groupSearches}${threadPart}

Merge the results and drop repeats (same channel and ts). Leave out bot messages.

Answer with JSON only, no other text, in this shape:
{"messages":[{"channelId":"C123","channelName":"general, or null for a DM","author":"display name","authorIsMe":false,"isDm":true,"isGroupDm":false,"groupSize":null,"isSelfNote":false,"mentionsMe":false,"mentionsMyGroup":false,"text":"the message, cut after 300 characters","ts":"1764150000.123456","threadTs":"ts of the thread root, or null","permalink":"https://… or null"}]}

- \`isDm\`: a DM or group DM. \`isGroupDm\`: a group DM (with more than one other person). \`isSelfNote\`: a message I sent in the DM with myself.
- \`groupSize\`: for a group DM, how many people are in it, me included, counted from the participants the tool lists; null when it lists none, or when not a group DM.
- \`mentionsMe\`: the text has <@ME>. @here, @channel and @everyone don't count.
- \`mentionsMyGroup\`: the text has a group mention from the group searches above${groups.length === 0 ? ' (there are none, so always false)' : ''}.
- Use the exact channel id, ts and permalink the tools give. Never make one up.
- No messages: {"messages":[]}.`
}

/** Claude may miss a group mention; the raw text says it for sure. */
function withGroupMention(message: SlackMessage, groups: string[]): SlackMessage {
  const mentioned = groups.some((group) => message.text.includes(`<@${group}>`))
  return mentioned && !message.mentionsMyGroup ? { ...message, mentionsMyGroup: true } : message
}

/** `slack:` key of the thread root (else the message itself), and ticket keys in the text. */
export function slackKeys(message: SlackMessage): string[] {
  const keys = ticketKeysIn(message.text)
  const root = rootPermalink(message)
  return root ? [linkKey.slack(root), ...keys] : keys
}

/** Slack permalinks end in `/p<ts without the dot>`; a reply's root has the thread's ts there. */
function rootPermalink(message: SlackMessage): string | null {
  if (!message.permalink) return null
  const bare = message.permalink.split('?')[0]
  if (!message.threadTs || message.threadTs === message.ts) return bare
  return bare.replace(/\/p\d+$/, `/p${message.threadTs.replace('.', '')}`)
}

function tsToMs(ts: string): number | null {
  const seconds = Number(ts)
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : null
}
