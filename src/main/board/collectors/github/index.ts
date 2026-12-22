import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { linkKey, ticketKeysIn, type GithubPr } from '@shared/board'
import type { CollectorFactory } from '..'
import { expandHome } from '../../paths'
import {
  execCommand,
  Poller,
  StateFile,
  stateFilePath,
  type CommandRunner,
  type PollContext,
  type PollHost,
  type PollResult
} from '../poller'
import {
  LINKED_MAX,
  LISTS_QUERY,
  LinkedResponse,
  ListsResponse,
  linkedQuery,
  NodesResponse,
  listSearches,
  nodesQuery,
  toPayload,
  type RawPr
} from './query'

const GH_TIMEOUT_MS = 60 * 1000

/**
 * What has been emitted: per PR url, its node id, a hash of what was sent,
 * and whether a review was ever asked of me (so it is followed until it closes).
 */
const GithubState = z.object({
  prs: z
    .record(
      z.string(),
      z.object({ id: z.string(), hash: z.string(), asked: z.boolean().default(false) })
    )
    .default({})
})
type GithubState = z.infer<typeof GithubState>

export interface GithubDeps {
  dataDir: string
  /** Unset: runs the real `gh`. */
  run?: CommandRunner
  /** For the login shell's PATH, so `gh` is found when the app is opened from Finder. */
  host?: PollHost
}

/**
 * GitHub: my open PRs, PRs where a review is asked of me, my PRs merged or
 * closed today, and the PRs on open cards, through `gh api graphql`. Emits `github/pr` only when what it
 * would send changed. Never writes anything on GitHub.
 */
export function createGithubCollector(deps: GithubDeps): Poller {
  const run = deps.run ?? execCommand
  const state = new StateFile(stateFilePath(deps.dataDir, 'github'), GithubState)
  const remotes = new Map<string, string | null>()

  const gh = async (args: string[]): Promise<unknown> => {
    const env = (await deps.host?.connected()?.environment())?.env ?? process.env
    const result = await run('gh', ['api', 'graphql', ...args], { env, timeoutMs: GH_TIMEOUT_MS })
    if (result.code !== 0) {
      const reason = result.stderr.trim().split('\n')[0] || `exit ${result.code}`
      throw new Error(`gh failed: ${reason}`)
    }
    try {
      return JSON.parse(result.stdout)
    } catch {
      throw new Error('gh printed something that is not JSON')
    }
  }

  const poll = async (ctx: PollContext): Promise<PollResult> => {
    const searches = listSearches(ctx.clock.now())
    const lists = ListsResponse.parse(
      await gh([
        '-f',
        `query=${LISTS_QUERY}`,
        '-f',
        `mine=${searches.mine}`,
        '-f',
        `review=${searches.review}`,
        '-f',
        `closed=${searches.closed}`
      ])
    ).data
    const me = lists.viewer.login
    const reviewAsked = new Set(present(lists.review.nodes).map((pr) => pr.url))
    const found = new Map<string, RawPr>()
    for (const pr of [
      ...present(lists.mine.nodes),
      ...present(lists.review.nodes),
      ...present(lists.closed.nodes)
    ]) {
      found.set(pr.url, pr)
    }

    const before = await state.read()
    const gone = Object.entries(before.prs).filter(([url]) => !found.has(url))
    if (gone.length > 0) {
      const ids = gone.map(([, entry]) => entry.id)
      const nodes = NodesResponse.parse(await gh(['-f', `query=${nodesQuery(ids)}`])).data.nodes
      for (const pr of present(nodes)) found.set(pr.url, pr)
    }

    // Someone else's PR, found by Slack, Chrome or Claude: no list has it, yet its card ends when it merges.
    const linked = new Set(
      ctx
        .openCardLinks()
        .filter((key) => key.startsWith('pr:'))
        .map((key) => key.slice('pr:'.length))
    )
    const unknown = [...linked].filter((url) => !found.has(url)).slice(0, LINKED_MAX)
    if (unknown.length > 0) {
      const data = LinkedResponse.parse(await gh(['-f', `query=${linkedQuery(unknown)}`])).data
      // GitHub's url may differ from the card's (case), and it is what the state is keyed by.
      for (const pr of present(Object.values(data))) {
        found.set(pr.url, pr)
        linked.add(pr.url)
      }
    }

    const repos = await localRepos(ctx.settings.watchedRepos, remotes)
    const after: GithubState = { prs: {} }
    let sent = 0
    for (const raw of found.values()) {
      const payload = toPayload(raw, me, reviewAsked.has(raw.url))
      const hash = hashOf(payload)
      const asked = payload.reviewAskedOfMe || (before.prs[raw.url]?.asked ?? false)
      // A review I did stays followed, so its merge or close is still seen.
      const stillMine = payload.state === 'open' && (payload.isMine || asked)
      const closedToday =
        payload.state !== 'open' && lists.closed.nodes.some((n) => n?.url === raw.url)
      if (stillMine || closedToday || linked.has(raw.url))
        after.prs[raw.url] = { id: raw.id, hash, asked }
      if (before.prs[raw.url]?.hash === hash) continue
      ctx.emit({
        id: `github:pr:${raw.url}:${hash}`,
        source: 'github',
        kind: 'pr',
        payload,
        keys: prKeys(payload, repos)
      })
      sent++
    }
    await state.write(after)
    return { detail: `${found.size} PRs${sent > 0 ? `, ${sent} changed` : ''}` }
  }

  return new Poller({
    id: 'github',
    label: 'GitHub',
    minutes: (settings) => settings.pollMinutes.github,
    poll
  })
}

export const githubCollector: CollectorFactory = (env) =>
  createGithubCollector({ dataDir: env.dataDir, host: env.polls })

function present(nodes: (RawPr | null)[]): RawPr[] {
  return nodes.filter((node): node is RawPr => node !== null)
}

/** `updatedAt` is left out: a new comment alone changes nothing the board reads. */
function hashOf(payload: GithubPr): string {
  return createHash('sha256')
    .update(JSON.stringify({ ...payload, updatedAt: undefined }))
    .digest('hex')
    .slice(0, 16)
}

function prKeys(pr: GithubPr, repos: Map<string, string>): string[] {
  const keys = [linkKey.pr(pr.url), ...ticketKeysIn(pr.title), ...ticketKeysIn(pr.branch)]
  const local = repos.get(pr.repo.toLowerCase())
  if (local) keys.push(linkKey.branch(local, pr.branch))
  return [...new Set(keys)]
}

/** `owner/name` (lower case) to the folder, for the watched repos whose origin is on GitHub. */
async function localRepos(
  folders: string[],
  cache: Map<string, string | null>
): Promise<Map<string, string>> {
  const repos = new Map<string, string>()
  for (const folder of folders) {
    const path = expandHome(folder)
    if (!cache.has(path)) cache.set(path, await githubRemote(path))
    const name = cache.get(path)
    if (name) repos.set(name, path)
  }
  return repos
}

/** Reads `.git/config` only: no git process. A worktree (where `.git` is a file) is skipped. */
async function githubRemote(folder: string): Promise<string | null> {
  try {
    const config = await readFile(join(folder, '.git', 'config'), 'utf8')
    const match = /url\s*=\s*\S*github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/m.exec(config)
    return match ? match[1].toLowerCase() : null
  } catch {
    return null
  }
}
