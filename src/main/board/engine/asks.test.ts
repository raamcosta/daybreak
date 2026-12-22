import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkKey } from '@shared/board'
import {
  SLACK_APP,
  appFocus,
  fakeClaude,
  githubPr,
  harness,
  slackMessage,
  time,
  type FakeClaude,
  type Harness
} from './testHarness'

const THREAD = 'https://example.slack.com/archives/C1/p1764150000000100'
const DM = 'https://example.slack.com/archives/D1/p1764150000000100'
const GROUP = 'https://example.slack.com/archives/G1/p1764150000000100'

function askFor(permalink: string): string {
  return JSON.stringify({
    changes: [
      {
        op: 'create',
        title: 'Answer Alice',
        column: 'today',
        isAsk: true,
        links: [linkKey.slack(permalink)],
        reason: 'Alice asked you something'
      }
    ]
  })
}

const fromAnaInDm = slackMessage({
  channelId: 'D1',
  channelName: null,
  isDm: true,
  isGroupDm: false,
  mentionsMe: false,
  text: 'can you send me the release notes?',
  permalink: DM
})

function fromMe(overrides: Parameters<typeof slackMessage>[0]): ReturnType<typeof slackMessage> {
  return slackMessage({
    author: 'me',
    authorIsMe: true,
    mentionsMe: false,
    text: 'done, sent them',
    ...overrides
  })
}

let h: Harness | undefined
let claudeDir: string | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
  if (claudeDir) await rm(claudeDir, { recursive: true, force: true })
  claudeDir = undefined
})

async function withClaude(answers: string[]): Promise<[Harness, FakeClaude]> {
  claudeDir = await mkdtemp(join(tmpdir(), 'daybreak-asks-'))
  const claude = await fakeClaude(claudeDir, answers)
  h = await harness({ start: time(9, 0), claude: { routesPath: claude.routesPath } })
  await h.at(time(9, 0), appFocus(SLACK_APP))
  return [h, claude]
}

async function runFinished(board: Harness, runs: number, claude: FakeClaude): Promise<void> {
  await vi.waitFor(async () => expect(await claude.prompts()).toHaveLength(runs), {
    timeout: 5000
  })
  await vi.waitFor(() => expect(board.snapshot().reasoner?.at).toBe(board.clock.now()), {
    timeout: 5000
  })
}

describe('Slack asks', () => {
  it('leaves an ask open when I reply, and lets Claude judge whether my reply settled it', async () => {
    const [board, claude] = await withClaude([
      askFor(THREAD),
      JSON.stringify({
        changes: [{ op: 'done', cardId: 'c1', reason: 'You sent Alice the notes' }]
      })
    ])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    expect(board.card('Answer Alice')).toMatchObject({ isAsk: true, column: 'today' })

    await board.at(time(9, 10), fromMe({ permalink: THREAD, threadTs: '1764150000.000100' }))
    expect(board.card('Answer Alice')).toMatchObject({ isAsk: true, column: 'today' })

    await board.at(time(9, 12))
    await runFinished(board, 2, claude)
    const prompt = (await claude.prompts())[1]
    expect(prompt).toContain('"messages"')
    expect(prompt).toContain('done, sent them')
    expect(board.card('Answer Alice')).toMatchObject({ isAsk: false, column: 'done' })
    expect(board.trail('Answer Alice').at(-1)).toBe('You sent Alice the notes')
  })

  it('still makes the ask when the Board restarts before Claude runs', async () => {
    const [board, claude] = await withClaude([askFor(DM)])
    await board.at(time(9, 1), fromAnaInDm)
    await board.restart(time(9, 2))
    await board.at(time(9, 3, 1))
    await runFinished(board, 1, claude)

    expect((await claude.prompts())[0]).toContain('can you send me the release notes?')
    expect(board.card('Answer Alice').links).toContain(linkKey.slack(DM))
  })

  it("shows Claude a card's latest linked messages in later runs, so it can tell the work is finished", async () => {
    const [board, claude] = await withClaude([
      JSON.stringify({
        changes: [
          {
            op: 'link',
            cardId: 'c1',
            keys: [linkKey.slack(THREAD)],
            spanIds: [],
            reason: 'Same PR'
          }
        ]
      }),
      JSON.stringify({ changes: [] })
    ])
    await board.at(time(9, 1), githubPr())
    await board.at(
      time(9, 3),
      slackMessage({ text: 'version 1.7.3 is released', mentionsMe: false })
    )
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)
    expect(board.card('Hide the popup window').links).toContain(linkKey.slack(THREAD))

    await board.at(
      time(9, 20),
      slackMessage({
        text: 'lunch?',
        ts: '1764151000.000100',
        channelId: 'C2',
        permalink: 'https://example.slack.com/archives/C2/p1764151000000100'
      })
    )
    await board.at(time(9, 23))
    await runFinished(board, 2, claude)

    const second = (await claude.prompts())[1]
    const card = second.slice(second.indexOf('Hide the popup window'))
    expect(card.slice(0, card.indexOf('"label"'))).toContain('version 1.7.3 is released')
  })

  it('lets Claude mark any card done, not only asks', async () => {
    const [board, claude] = await withClaude([
      JSON.stringify({
        changes: [{ op: 'done', cardId: 'c1', reason: 'Looks finished' }]
      })
    ])
    await board.at(time(9, 1), githubPr())
    await board.at(time(9, 3), slackMessage())
    await board.at(time(9, 6))
    await runFinished(board, 1, claude)

    expect(board.card('Hide the popup window').column).toBe('done')
    expect(board.trail('Hide the popup window').at(-1)).toBe('Looks finished')
  })

  it('makes an ask of a request to a whole group DM, and tells Claude where it was', async () => {
    const [board, claude] = await withClaude([askFor(GROUP)])
    await board.at(
      time(9, 1),
      slackMessage({
        channelId: 'G1',
        channelName: null,
        isDm: true,
        isGroupDm: true,
        mentionsMe: false,
        mentionsMyGroup: true,
        text: 'can someone look at the release notes?',
        permalink: GROUP
      })
    )
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    const prompt = (await claude.prompts())[0]
    expect(prompt).toContain('"where":"a group DM"')
    expect(prompt).toContain('"mentionsMyGroup":true')
    expect(board.card('Answer Alice')).toMatchObject({ isAsk: true })
  })

  it('tells Claude how many people are in a group DM', async () => {
    const [board, claude] = await withClaude([askFor(GROUP)])
    await board.at(
      time(9, 1),
      slackMessage({
        channelId: 'G1',
        channelName: null,
        isDm: true,
        isGroupDm: true,
        groupSize: 3,
        mentionsMe: false,
        text: 'Hey guys, PR for adding a field: github.com/acme/app/pull/12',
        permalink: GROUP
      })
    )
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    expect((await claude.prompts())[0]).toContain('"where":"a group DM of 3 people"')
  })

  it('tells Claude I wrote after a message, and still lets it make the ask', async () => {
    const [board, claude] = await withClaude([askFor(THREAD)])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 2), fromMe({ permalink: THREAD, text: 'on it' }))
    await board.at(time(9, 4))
    await runFinished(board, 1, claude)

    expect((await claude.prompts())[0]).toContain('"iWroteLater":true')
    expect(board.card('Answer Alice')).toMatchObject({ isAsk: true })
  })

  it('counts a later message of mine anywhere in a DM with just me as writing after it', async () => {
    const [board, claude] = await withClaude([askFor(DM)])
    await board.at(time(9, 1), fromAnaInDm)
    await board.at(
      time(9, 2),
      fromMe({
        channelId: 'D1',
        channelName: null,
        isDm: true,
        isGroupDm: false,
        permalink: 'https://example.slack.com/archives/D1/p1764150600000200'
      })
    )
    await board.at(time(9, 4))
    await runFinished(board, 1, claude)

    const prompt = (await claude.prompts())[0]
    expect(prompt).toContain('"where":"a DM with just me"')
    expect(prompt).toContain('"iWroteLater":true')
  })

  it('lets Claude merge an ask into a review card that is already done, which stays done', async () => {
    const pr = 'https://github.com/example/acme-app/pull/338'
    const review = {
      url: pr,
      number: 338,
      title: 'Fix the iOS job',
      isMine: false,
      author: 'grace',
      reviewAskedOfMe: true
    }
    const [board, claude] = await withClaude([
      askFor(THREAD),
      JSON.stringify({
        changes: [
          {
            op: 'merge',
            fromId: 'c1',
            intoId: 'c2',
            reason: 'Alice asked about the PR you reviewed'
          }
        ]
      })
    ])
    await board.at(time(9, 1), githubPr(review))
    await board.at(time(9, 2), slackMessage({ text: 'can you look at PR #338?' }))
    await board.at(time(9, 4))
    await runFinished(board, 1, claude)
    await board.at(time(9, 10), githubPr({ ...review, state: 'merged' }))
    expect(board.card('Review: Fix the iOS job').column).toBe('done')

    await board.at(
      time(9, 20),
      slackMessage({ text: 'thanks!', ts: '1764150900.000300', threadTs: '1764150000.000100' })
    )
    await board.at(time(9, 22))
    await runFinished(board, 2, claude)

    expect((await claude.prompts())[1]).toContain('"place": "Done"')
    expect(board.snapshot().reasoner).toMatchObject({ proposed: 1, applied: 1 })
    expect(board.snapshot().cards.some((card) => card.title === 'Answer Alice')).toBe(false)
    const merged = board.card('Review: Fix the iOS job')
    expect(merged.column).toBe('done')
    expect(merged.links).toContain(linkKey.slack(THREAD))
  })

  it('finishes an ask when the PR Claude linked it to is merged, though no review was asked of me', async () => {
    const pr = 'https://github.com/example/acme-app/pull/343'
    const [board, claude] = await withClaude([
      JSON.stringify({
        changes: [
          {
            op: 'create',
            title: "Review Grace's fix (PR #343)",
            column: 'today',
            isAsk: true,
            links: [linkKey.slack(DM), linkKey.pr(pr)],
            reason: 'Grace asked you to review this fix'
          }
        ]
      })
    ])
    const theirs = {
      url: pr,
      number: 343,
      title: 'Fix the SDK pipelines',
      isMine: false,
      author: 'grace'
    }
    await board.at(time(9, 0), fromAnaInDm)
    // A PR the Board has not seen makes Claude run at once.
    await board.at(time(9, 1), githubPr({ ...theirs, reviewAskedOfMe: false }))
    await runFinished(board, 1, claude)
    expect(board.card("Review Grace's fix (PR #343)").links).toContain(linkKey.pr(pr))

    await board.at(time(9, 6), githubPr({ ...theirs, reviewAskedOfMe: false, state: 'merged' }))
    const card = board.card("Review Grace's fix (PR #343)")
    expect(card.column).toBe('done')
    expect(board.trail(card.title).at(-1)).toBe('Done: PR #343 was merged')
  })

  it('shows Claude the whole board, with the asks I dismissed marked so it cannot change them', async () => {
    const other = 'https://example.slack.com/archives/C2/p1764150600000100'
    const [board, claude] = await withClaude([
      askFor(THREAD),
      JSON.stringify({
        changes: [{ op: 'rename', cardId: 'x1', title: 'Answer Alice now', reason: 'Clearer' }]
      })
    ])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)
    board.board.actions.dismissAsk(board.card('Answer Alice').id)

    await board.at(time(9, 30), slackMessage({ channelId: 'C2', text: 'lunch?', permalink: other }))
    await board.at(time(9, 32))
    await runFinished(board, 2, claude)

    const prompt = (await claude.prompts())[1]
    expect(prompt).toContain('"id": "x1"')
    expect(prompt).toContain('"place": "Dismissed"')
    expect(board.snapshot().reasoner).toMatchObject({ proposed: 1, applied: 0 })
  })

  it('says an ask I mark done was already done, and drops its ask buttons', async () => {
    const [board, claude] = await withClaude([askFor(THREAD)])
    await board.at(time(9, 1), slackMessage())
    await board.at(time(9, 3))
    await runFinished(board, 1, claude)

    board.board.actions.markDone(board.card('Answer Alice').id)

    expect(board.card('Answer Alice')).toMatchObject({ isAsk: false, column: 'done' })
    expect(board.trail('Answer Alice').at(-1)).toBe('You said it is already done')
  })
})
