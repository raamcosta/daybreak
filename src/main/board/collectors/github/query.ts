import { z } from 'zod'
import type { GithubPr } from '@shared/board'

/** The fields read for each pull request. */
const PR_FIELDS = `
fragment pr on PullRequest {
  id url number title isDraft state updatedAt headRefName
  repository { nameWithOwner }
  author { login }
  reviewDecision
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestReviews(first: 10) { nodes { author { login } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`

/**
 * One query for the three lists. `user-review-requested` leaves out reviews
 * asked of a team I'm in, which are mostly bots and org-wide teams.
 */
export const LISTS_QUERY = `query($mine: String!, $review: String!, $closed: String!) {
  viewer { login }
  mine: search(query: $mine, type: ISSUE, first: 25) { nodes { ...pr } }
  review: search(query: $review, type: ISSUE, first: 25) { nodes { ...pr } }
  closed: search(query: $closed, type: ISSUE, first: 25) { nodes { ...pr } }
}
${PR_FIELDS}`

/** PRs that left the lists since the last poll (closed on another day, review done…). */
export function nodesQuery(ids: string[]): string {
  return `query {
  nodes(ids: ${JSON.stringify(ids)}) { ...pr }
}
${PR_FIELDS}`
}

/** Enough for every PR on a busy board, few enough for one query. */
export const LINKED_MAX = 50

/** PRs on my cards that no list has, e.g. one a Slack message asked me to review. */
export function linkedQuery(urls: string[]): string {
  const lookups = urls.map((url, i) => `  p${i}: resource(url: ${JSON.stringify(url)}) { ...pr }`)
  return `query {
${lookups.join('\n')}
}
${PR_FIELDS}`
}

/** The search strings, for `day` (`YYYY-MM-DD`). */
/** `now` is in ms; "closed today" starts at my local midnight, not GitHub's UTC one. */
export function listSearches(now: number): { mine: string; review: string; closed: string } {
  return {
    mine: 'is:pr is:open author:@me archived:false',
    review: 'is:pr is:open user-review-requested:@me archived:false',
    closed: `is:pr author:@me closed:>=${localMidnight(now)}`
  }
}

/** Local midnight of the day of `now`, as `2026-11-26T00:00:00+01:00`. */
export function localMidnight(now: number): string {
  const date = new Date(now)
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const pad = (n: number): string => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const offset = -midnight.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const day = `${midnight.getFullYear()}-${pad(midnight.getMonth() + 1)}-${pad(midnight.getDate())}`
  return `${day}T00:00:00${sign}${pad(offset / 60)}:${pad(offset % 60)}`
}

const Login = z.object({ login: z.string() }).nullable()

export const RawPr = z.object({
  id: z.string(),
  url: z.string(),
  number: z.number().int(),
  title: z.string(),
  isDraft: z.boolean(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  updatedAt: z.string(),
  headRefName: z.string(),
  repository: z.object({ nameWithOwner: z.string() }),
  author: Login,
  reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
  reviewRequests: z.object({
    nodes: z.array(
      z.object({
        requestedReviewer: z
          .object({ login: z.string().optional(), slug: z.string().optional() })
          .nullable()
      })
    )
  }),
  latestReviews: z.object({ nodes: z.array(z.object({ author: Login })) }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z.object({ state: z.string() }).nullable()
        })
      })
    )
  })
})
export type RawPr = z.infer<typeof RawPr>

// Search results that aren't PRs come back as empty objects.
const MaybePr = z.union([
  RawPr,
  z
    .object({})
    .strict()
    .transform(() => null)
])
const Nodes = z.object({ nodes: z.array(MaybePr.nullable()) })

export const ListsResponse = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    mine: Nodes,
    review: Nodes,
    closed: Nodes
  })
})

export const NodesResponse = z.object({
  data: z.object({ nodes: z.array(MaybePr.nullable()) })
})

export const LinkedResponse = z.object({
  data: z.record(z.string(), MaybePr.nullable())
})

/** A raw PR as the board's `github/pr` payload. */
export function toPayload(raw: RawPr, me: string, reviewAskedOfMe: boolean): GithubPr {
  const author = raw.author?.login ?? 'ghost'
  const requested = raw.reviewRequests.nodes.flatMap((node) => {
    const reviewer = node.requestedReviewer
    return reviewer?.login ?? reviewer?.slug ?? []
  })
  const reviewed = raw.latestReviews.nodes.flatMap((node) => node.author?.login ?? [])
  return {
    url: raw.url,
    repo: raw.repository.nameWithOwner,
    number: raw.number,
    title: raw.title,
    author,
    branch: raw.headRefName,
    isMine: author.toLowerCase() === me.toLowerCase(),
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : 'open',
    draft: raw.isDraft,
    reviewAskedOfMe,
    reviewState: reviewState(raw),
    ci: ciState(raw.commits.nodes[0]?.commit.statusCheckRollup?.state),
    reviewers: [...new Set([...requested, ...reviewed])].sort(),
    updatedAt: raw.updatedAt
  }
}

function reviewState(raw: RawPr): GithubPr['reviewState'] {
  switch (raw.reviewDecision) {
    case 'APPROVED':
      return 'approved'
    case 'CHANGES_REQUESTED':
      return 'changes_requested'
    case 'REVIEW_REQUIRED':
      return 'pending'
    default:
      return raw.reviewRequests.nodes.length > 0 ? 'pending' : 'none'
  }
}

function ciState(state: string | undefined): GithubPr['ci'] {
  switch (state) {
    case 'SUCCESS':
      return 'passing'
    case 'FAILURE':
    case 'ERROR':
      return 'failing'
    case 'PENDING':
    case 'EXPECTED':
      return 'pending'
    default:
      return 'none'
  }
}
