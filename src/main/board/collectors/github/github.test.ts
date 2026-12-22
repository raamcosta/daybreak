import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GithubPr } from '@shared/board'
import { pollWorld } from '../poller/testSupport'
import type { CommandRunner } from '../poller'
import { createGithubCollector } from '.'
import type { RawPr } from './query'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const MINUTE = 60 * 1000

function rawPr(number: number, extra: Partial<RawPr> = {}): RawPr {
  return {
    id: `PR_${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    number,
    title: `[ABC-${number}] Change ${number}`,
    isDraft: false,
    state: 'OPEN',
    updatedAt: '2026-11-26T10:00:00Z',
    headRefName: `feature/ABC-${number}-change`,
    repository: { nameWithOwner: 'acme/app' },
    author: { login: 'me' },
    reviewDecision: 'REVIEW_REQUIRED',
    reviewRequests: { nodes: [{ requestedReviewer: { login: 'alice' } }] },
    latestReviews: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] },
    ...extra
  }
}

/** Stands in for `gh api graphql`: answers the lists query and the nodes query from `lists`. */
function fakeGh(): {
  run: CommandRunner
  lists: { mine: RawPr[]; review: RawPr[]; closed: RawPr[] }
  byId: Map<string, RawPr>
  byUrl: Map<string, RawPr>
  calls: string[][]
  fail: { next: string | null }
} {
  const lists = { mine: [] as RawPr[], review: [] as RawPr[], closed: [] as RawPr[] }
  const byId = new Map<string, RawPr>()
  const byUrl = new Map<string, RawPr>()
  const calls: string[][] = []
  const fail = { next: null as string | null }
  const run: CommandRunner = async (program, args) => {
    calls.push([program, ...args])
    if (fail.next) {
      const stderr = fail.next
      fail.next = null
      return { stdout: '', stderr, code: 1 }
    }
    const query = args.find((arg) => arg.startsWith('query=')) ?? ''
    if (query.includes('nodes(ids:')) {
      const ids = [...query.matchAll(/"(PR_\d+)"/g)].map((match) => match[1])
      const nodes = ids.map((id) => byId.get(id) ?? null)
      return { stdout: JSON.stringify({ data: { nodes } }), stderr: '', code: 0 }
    }
    if (query.includes('resource(url:')) {
      const lookups = [...query.matchAll(/(p\d+): resource\(url: "([^"]+)"\)/g)]
      const data = Object.fromEntries(
        lookups.map(([, alias, url]) => [alias, byUrl.get(url) ?? null])
      )
      return { stdout: JSON.stringify({ data }), stderr: '', code: 0 }
    }
    const data = {
      viewer: { login: 'me' },
      mine: { nodes: lists.mine },
      // Search results that aren't PRs come back as empty objects.
      review: { nodes: [...lists.review, {}] },
      closed: { nodes: lists.closed }
    }
    return { stdout: JSON.stringify({ data }), stderr: '', code: 0 }
  }
  return { run, lists, byId, byUrl, calls, fail }
}

const payloads = (events: { payload: unknown }[]): GithubPr[] =>
  events.map((event) => event.payload as GithubPr)

describe('GitHub poller', () => {
  it('emits each PR on the first poll, with its keys', async () => {
    const repo = join(pollWorld(NOON).dataDir, 'app')
    mkdirSync(join(repo, '.git'), { recursive: true })
    writeFileSync(
      join(repo, '.git', 'config'),
      '[remote "origin"]\n\turl = git@github.com:Acme/app.git\n'
    )
    const world = pollWorld(NOON, { watchedRepos: [repo] })
    const gh = fakeGh()
    gh.lists.mine = [rawPr(1)]
    gh.lists.review = [rawPr(2, { author: { login: 'alice' }, reviewDecision: null })]
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()

    expect(payloads(world.emitted)).toEqual([
      {
        url: 'https://github.com/acme/app/pull/1',
        repo: 'acme/app',
        number: 1,
        title: '[ABC-1] Change 1',
        author: 'me',
        branch: 'feature/ABC-1-change',
        isMine: true,
        state: 'open',
        draft: false,
        reviewAskedOfMe: false,
        reviewState: 'pending',
        ci: 'pending',
        reviewers: ['alice'],
        updatedAt: '2026-11-26T10:00:00Z'
      },
      expect.objectContaining({ number: 2, isMine: false, reviewAskedOfMe: true })
    ])
    expect(world.emitted[0].keys).toEqual([
      'pr:https://github.com/acme/app/pull/1',
      'ticket:ABC-1',
      `branch:${repo}@feature/ABC-1-change`
    ])
    expect(github.status()).toMatchObject({ state: 'polling', lastPollAt: NOON })
    expect(gh.calls[0].slice(0, 3)).toEqual(['gh', 'api', 'graphql'])
    expect(gh.calls[0]).toContain('review=is:pr is:open user-review-requested:@me archived:false')
    const closed = gh.calls[0].find((arg) => arg.startsWith('closed=')) ?? ''
    const since = /closed:>=(\S+)$/.exec(closed)?.[1] ?? ''
    expect(since).toMatch(/^2026-11-26T00:00:00[+-]\d\d:\d\d$/)
    expect(Date.parse(since)).toBe(new Date(2026, 10, 26).getTime())
    github.stop()
  })

  it('emits a PR again only when something it reports changed', async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    gh.lists.mine = [rawPr(1)]
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()
    expect(world.emitted).toHaveLength(1)

    // A new comment only moves updatedAt.
    gh.lists.mine = [rawPr(1, { updatedAt: '2026-11-26T11:00:00Z' })]
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(world.emitted).toHaveLength(1)

    gh.lists.mine = [
      rawPr(1, { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } })
    ]
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(payloads(world.emitted).map((pr) => pr.ci)).toEqual(['pending', 'failing'])
    expect(world.emitted[0].id).not.toBe(world.emitted[1].id)
    github.stop()
  })

  it('follows a PR that left the lists, e.g. merged while I was away', async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    gh.lists.mine = [rawPr(1)]
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()

    world.activity.set('away', world.clock.now())
    world.clock.advance(24 * 60 * MINUTE)
    gh.lists.mine = []
    gh.byId.set('PR_1', rawPr(1, { state: 'MERGED', reviewDecision: 'APPROVED' }))
    world.activity.set('active', world.clock.now())
    await github.idle()
    expect(payloads(world.emitted).map((pr) => pr.state)).toEqual(['open', 'merged'])

    // It is not followed any more.
    const calls = gh.calls.length
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(gh.calls).toHaveLength(calls + 1)
    expect(world.emitted).toHaveLength(2)
    github.stop()
  })

  it('follows a review asked of me until the PR is merged, after I reviewed it', async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    const theirs = { author: { login: 'alice' }, reviewDecision: null }
    gh.lists.review = [rawPr(2, theirs)]
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()

    gh.lists.review = []
    gh.byId.set('PR_2', rawPr(2, theirs))
    for (let poll = 0; poll < 3; poll++) {
      world.clock.advance(3 * MINUTE)
      await github.idle()
    }
    expect(payloads(world.emitted).map((pr) => pr.reviewAskedOfMe)).toEqual([true, false])

    gh.byId.set('PR_2', rawPr(2, { ...theirs, state: 'MERGED' }))
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(payloads(world.emitted).map((pr) => pr.state)).toEqual(['open', 'open', 'merged'])

    const calls = gh.calls.length
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(gh.calls).toHaveLength(calls + 1)
    github.stop()
  })

  it("follows someone else's PR while a card has it, so its merge is seen", async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    const theirs = rawPr(5, { author: { login: 'grace' }, reviewRequests: { nodes: [] } })
    gh.byUrl.set(theirs.url, theirs)
    gh.byId.set(theirs.id, theirs)
    world.links = [`pr:${theirs.url}`, 'slack:https://acme.slack.com/archives/D1/p1']
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()
    expect(payloads(world.emitted)).toEqual([
      expect.objectContaining({ number: 5, isMine: false, state: 'open', reviewAskedOfMe: false })
    ])

    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(world.emitted).toHaveLength(1)

    const merged = { ...theirs, state: 'MERGED' as const }
    gh.byUrl.set(theirs.url, merged)
    gh.byId.set(theirs.id, merged)
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(payloads(world.emitted).map((pr) => pr.state)).toEqual(['open', 'merged'])
    expect(world.emitted[1].keys).toContain(`pr:${theirs.url}`)

    // Its card is done: nothing asks about it any more.
    world.links = []
    world.clock.advance(3 * MINUTE)
    await github.idle()
    const calls = gh.calls.length
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(gh.calls).toHaveLength(calls + 1)
    expect(world.emitted).toHaveLength(2)
    github.stop()
  })

  it('finds the branch key of a watched repo written with ~', async () => {
    const home = pollWorld(NOON).dataDir
    const repo = join(home, 'code', 'app')
    mkdirSync(join(repo, '.git'), { recursive: true })
    writeFileSync(
      join(repo, '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/acme/app.git\n'
    )
    const before = process.env.HOME
    process.env.HOME = home
    try {
      const world = pollWorld(NOON, { watchedRepos: ['~/code/app'] })
      const gh = fakeGh()
      gh.lists.mine = [rawPr(1)]
      const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
      github.start(world.ctx)
      await github.idle()
      github.stop()
      expect(world.emitted[0].keys).toContain(`branch:${repo}@feature/ABC-1-change`)
    } finally {
      process.env.HOME = before
    }
  })

  it('does not emit again after a restart', async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    gh.lists.mine = [rawPr(1)]
    gh.lists.closed = [rawPr(3, { state: 'CLOSED' })]
    const first = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    first.start(world.ctx)
    await first.idle()
    first.stop()
    expect(world.emitted).toHaveLength(2)

    const again = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    again.start(world.ctx)
    await again.idle()
    again.stop()
    expect(world.emitted).toHaveLength(2)
  })

  it('shows gh failing as an error and tries again next interval', async () => {
    const world = pollWorld(NOON)
    const gh = fakeGh()
    gh.fail.next = 'HTTP 502: Bad Gateway'
    const github = createGithubCollector({ dataDir: world.dataDir, run: gh.run })
    github.start(world.ctx)
    await github.idle()
    expect(github.status()).toMatchObject({
      state: 'error',
      message: 'gh failed: HTTP 502: Bad Gateway'
    })
    world.clock.advance(3 * MINUTE)
    await github.idle()
    expect(github.status().state).toBe('polling')
    github.stop()
  })
})
