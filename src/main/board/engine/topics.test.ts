import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BoardSnapshot, Card, Topic } from '@shared/board'
import {
  SLACK_APP,
  appFocus,
  fakeClaude,
  harness,
  jiraIssue,
  journalGoals,
  slackMessage,
  time,
  type FakeClaude,
  type Harness
} from './testHarness'

const NOTHING = '{"changes": []}'
const DAY = '2026-11-26'
const POINTS = { Onboarding: ['Review PR #229', 'Review analytics PR #512'] }

let h: Harness | undefined
let claudeDir: string | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
  if (claudeDir) await rm(claudeDir, { recursive: true, force: true })
  claudeDir = undefined
})

async function withClaude(answers: string[], start = time(9, 0)): Promise<[Harness, FakeClaude]> {
  claudeDir = await mkdtemp(join(tmpdir(), 'daybreak-topics-'))
  const claude = await fakeClaude(claudeDir, answers)
  h = await harness({ start, claude: { routesPath: claude.routesPath } })
  await h.at(start, appFocus(SLACK_APP))
  return [h, claude]
}

/** A Slack message, then the run it brings 2 minutes later. */
async function claudeRuns(board: Harness, claude: FakeClaude, runs: number): Promise<void> {
  const at = board.clock.now() + 60_000
  await board.at(at, slackMessage({ ts: String(at / 1000), text: `ping ${runs}` }))
  await board.at(at + 2 * 60_000)
  await vi.waitFor(async () => expect(await claude.prompts()).toHaveLength(runs), {
    timeout: 5000
  })
  await vi.waitFor(() => expect(board.snapshot().reasoner?.at).toBe(board.clock.now()), {
    timeout: 5000
  })
}

function promptData(prompt: string): {
  cards: { id: string; title: string; topic?: string; ticketParents?: string[] }[]
  topics?: { id: string; name: string; cards: string[]; closed?: boolean; locked?: string[] }[]
  events: Record<string, unknown>[]
} {
  return JSON.parse(prompt.split('```json')[1]?.split('```')[0] ?? '{}')
}

const topicNamed = (snapshot: BoardSnapshot, name: string): Topic => {
  const found = snapshot.topics.find((topic) => topic.name === name)
  if (!found) throw new Error(`No topic "${name}"`)
  return found
}

describe('journal goals and topics', () => {
  it('makes a goal with points a topic, and keeps a one-line goal a card', async () => {
    h = await harness({ start: time(8, 0) })
    await h.at(time(8, 0), journalGoals(['Onboarding', 'Plan the demo'], DAY, POINTS))
    await h.at(time(8, 5), journalGoals(['Onboarding', 'Plan the demo'], DAY, POINTS))

    const snapshot = h.snapshot()
    expect(snapshot.cards.map((card) => card.title)).toEqual(['Plan the demo'])
    expect(snapshot.topics.map((topic) => [topic.name, topic.closedAt])).toEqual([
      ['Onboarding', null]
    ])
    expect(snapshot.topics[0].id).toMatch(/^t-/)

    await h.at(time(8, 10), journalGoals(['[x] Onboarding'], DAY, POINTS))
    expect(h.snapshot().topics).toEqual([])
  })

  it('turns an untouched goal card into a topic once points are written under it', async () => {
    h = await harness({ start: time(8, 0) })
    await h.at(time(8, 0), journalGoals(['Onboarding']))
    expect(h.snapshot().cards.map((card) => card.title)).toEqual(['Onboarding'])

    await h.at(time(8, 0, 3), journalGoals(['Onboarding'], DAY, POINTS))
    expect(h.snapshot().cards).toEqual([])
    expect(h.snapshot().topics.map((topic) => topic.name)).toEqual(['Onboarding'])
  })

  it('closes a removed goal topic with no cards, and keeps one that has cards', async () => {
    h = await harness({ start: time(8, 0) })
    const both = { ...POINTS, 'Release 1.7': ['Notes'] }
    await h.at(time(8, 0), journalGoals(['Onboarding', 'Release 1.7'], DAY, both))
    const release = topicNamed(h.snapshot(), 'Release 1.7')
    const card = h.board.actions.addCard({ title: 'Write the notes', column: 'today' })
    h.board.actions.setCardTopic({ cardId: card.id, topicId: release.id })

    await h.at(time(8, 5), journalGoals([], DAY))
    expect(h.snapshot().topics.map((topic) => topic.name)).toEqual(['Release 1.7'])
  })
})

describe('Claude and topics', () => {
  it('is told to keep different PRs apart and group them in a topic, and sees topics and Jira epics', async () => {
    const [board, claude] = await withClaude([NOTHING])
    await board.at(time(9, 0, 5), journalGoals(['Onboarding'], DAY, POINTS))
    const card = board.board.actions.addCard({ title: 'Review PR #229', column: 'today' })
    const topic = topicNamed(board.snapshot(), 'Onboarding')
    board.board.actions.setCardTopic({ cardId: card.id, topicId: topic.id })
    board.board.actions.linkCard({ cardId: card.id, key: 'ticket:ABC-4029' })
    const issue = jiraIssue('ABC-4029', 'in_progress', 'In Review')
    await board.at(time(9, 0, 10), {
      ...issue,
      payload: {
        ...(issue.payload as object),
        parent: { key: 'ABC-4000', summary: 'Dark mode', type: 'Epic' }
      }
    })
    // A ticket seen for the first time runs Claude at once.
    await vi.waitFor(() => expect(board.snapshot().reasoner?.ok).toBe(true), { timeout: 5000 })

    const [prompt] = await claude.prompts()
    expect(prompt).toContain('never merge\n  cards that have different pull requests')
    expect(prompt).toContain('Put such cards in the same topic instead')
    expect(prompt).toContain('Close a topic when all its cards are done')
    const data = promptData(prompt)
    expect(data.cards).toEqual([
      expect.objectContaining({
        id: 'c1',
        topic: 't1',
        ticketParents: ['ABC-4000 Dark mode (Epic)']
      })
    ])
    expect(data.topics).toEqual([
      expect.objectContaining({ id: 't1', name: 'Onboarding', cards: ['c1'] })
    ])
    expect(data.events).toContainEqual(
      expect.objectContaining({ ticket: 'ticket:ABC-4029', parent: 'ABC-4000 Dark mode (Epic)' })
    )
  })

  it('makes topics, puts cards in them, renames and closes them, and logs it all', async () => {
    const answer = JSON.stringify({
      changes: [
        {
          op: 'createTopic',
          ref: 'n1',
          name: 'Offline',
          cardIds: ['c1'],
          reason: 'Both are about dark mode'
        },
        { op: 'setTopic', cardId: 'c2', topicId: 'n1', reason: 'Same work' },
        { op: 'renameTopic', topicId: 'n1', name: 'Onboarding', reason: 'Clearer' }
      ]
    })
    const close = JSON.stringify({
      changes: [{ op: 'closeTopic', topicId: 't1', reason: 'All done for days' }]
    })
    const [board, claude] = await withClaude([answer, close])
    const a = board.board.actions.addCard({ title: 'Review PR #229', column: 'today' })
    const b = board.board.actions.addCard({ title: 'Review PR #512', column: 'today' })
    await claudeRuns(board, claude, 1)

    const topic = topicNamed(board.snapshot(), 'Onboarding')
    expect(board.card('Review PR #229').topicId).toBe(topic.id)
    expect(board.card('Review PR #512').topicId).toBe(topic.id)
    expect(board.trail('Review PR #512')).toContain('Same work')

    await claudeRuns(board, claude, 2)
    expect(board.snapshot().topics.map((each) => [each.name, each.closedAt !== null])).toEqual([
      ['Onboarding', true]
    ])
    const logged = board
      .decisions()
      .filter((each) => each.actor === 'claude')
      .map((each) => [each.change.op, each.cardId])
    expect(logged).toEqual([
      ['topicCreate', topic.id],
      ['topic', a.id],
      ['topic', b.id],
      ['topicRename', topic.id],
      ['topicClose', topic.id]
    ])
  })

  it('never changes a topic I set on a card, or a topic I named', async () => {
    const answer = JSON.stringify({
      changes: [
        { op: 'setTopic', cardId: 'c1', topicId: null, reason: 'Guess' },
        { op: 'renameTopic', topicId: 't1', name: 'Something else', reason: 'Guess' }
      ]
    })
    const [board, claude] = await withClaude([answer])
    const card = board.board.actions.addCard({ title: 'Review PR #229', column: 'today' })
    const topic = board.board.actions.createTopic({ name: 'Offline', cardId: card.id })
    await claudeRuns(board, claude, 1)

    expect(board.card('Review PR #229').topicId).toBe(topic.id)
    expect(board.snapshot().topics.map((each) => each.name)).toEqual(['Offline'])
    expect(board.snapshot().reasoner).toMatchObject({ proposed: 2, applied: 0 })
    const data = promptData((await claude.prompts())[0])
    expect(data.cards[0]).toMatchObject({
      placedByYou: expect.stringMatching(/ ago$/),
      locked: expect.arrayContaining(['place', 'topic'])
    })
    expect(data.topics?.[0]).toMatchObject({ locked: ['name'] })
  })

  it('turns a one-line goal card into a topic of its cards, and the goal then follows the topic', async () => {
    const answer = JSON.stringify({
      changes: [
        { op: 'goalToTopic', cardId: 'c2', cardIds: ['c1'], reason: 'Two reviews under one goal' },
        { op: 'goalToTopic', cardId: 'c1', cardIds: [], reason: 'Not a goal card' }
      ]
    })
    const [board, claude] = await withClaude([answer])
    const review = board.board.actions.addCard({ title: 'Review PR #229', column: 'today' })
    await board.at(time(9, 0, 5), journalGoals(['Onboarding']))
    await claudeRuns(board, claude, 1)

    const topic = topicNamed(board.snapshot(), 'Onboarding')
    expect(board.snapshot().cards.map((card) => [card.title, card.topicId])).toEqual([
      ['Review PR #229', topic.id]
    ])
    expect(board.snapshot().reasoner).toMatchObject({ proposed: 2, applied: 1 })
    expect(board.decisions().filter((each) => each.change.op === 'goalTopic')).toEqual([
      expect.objectContaining({ actor: 'claude', change: { op: 'goalTopic', topicId: topic.id } })
    ])

    // The goal maps to the topic now: the note again makes no card, and ticking it closes the topic.
    await board.at(time(9, 10), journalGoals(['Onboarding']))
    expect(board.snapshot().cards.map((card) => card.id)).toEqual([review.id])
    await board.at(time(9, 11), journalGoals(['[x] Onboarding']))
    expect(board.snapshot().topics).toEqual([
      expect.objectContaining({ id: topic.id, closedAt: time(9, 11) })
    ])
  })
})

const membership = (cards: Card[]): unknown =>
  cards
    .map((card) => ({ id: card.id, title: card.title, topicId: card.topicId }))
    .sort((a, b) => a.id.localeCompare(b.id))
const topicShape = (topics: Topic[]): unknown =>
  topics
    .map((topic) => ({ id: topic.id, name: topic.name, closed: topic.closedAt !== null }))
    .sort((a, b) => a.id.localeCompare(b.id))

describe('merging topics', () => {
  it('moves every card of a topic, done ones too, into another, closes it, and replays the same', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(SLACK_APP))
    const { actions } = board.board
    const release = actions.addCard({ title: 'Release library 1.7.3', column: 'today' })
    const review = actions.addCard({ title: 'Review XYZ-205', column: 'today' })
    const migration = actions.addCard({ title: 'Search index migration', column: 'today' })
    const filters = actions.createTopic({ name: 'Saved filters', cardId: release.id })
    actions.setCardTopic({ cardId: review.id, topicId: filters.id })
    const revamp = actions.createTopic({ name: 'Search revamp', cardId: migration.id })
    actions.markDone(release.id)

    await board.at(time(9, 30))
    expect(() => actions.mergeTopic({ topicId: filters.id, intoId: filters.id })).toThrow()
    actions.mergeTopic({ topicId: filters.id, intoId: revamp.id })

    const live = board.snapshot()
    expect(live.cards.map((card) => [card.title, card.topicId])).toEqual(
      expect.arrayContaining([
        ['Release library 1.7.3', revamp.id],
        ['Review XYZ-205', revamp.id],
        ['Search index migration', revamp.id]
      ])
    )
    // Closed and empty, it is no longer one of the board's topics.
    expect(live.topics.map((topic) => topic.name)).toEqual(['Search revamp'])
    expect(board.card('Release library 1.7.3')).toMatchObject({ column: 'done' })
    expect(board.card('Review XYZ-205').locks.topic).toBe(true)
    expect(() => actions.mergeTopic({ topicId: revamp.id, intoId: filters.id })).toThrow()
    expect(board.card('Search index migration').topicId).toBe(revamp.id)

    await board.at(time(23, 59, 59) + 999)
    const end = board.snapshot()
    await board.at(time(9, 0, 0, 27))
    const replay = await board.board.pastDay({ date: DAY, mode: 'replay' })
    expect(replay.skipped).toEqual([])
    expect(topicShape(replay.record?.topics ?? [])).toEqual(topicShape(end.topics))
    expect(membership(replay.record?.cards ?? [])).toEqual(membership(end.cards))
  })
})

describe('replaying a day with topics', () => {
  it('ends with the same topics, ids and cards in them as the live day, and saves them', async () => {
    const answer = JSON.stringify({
      changes: [
        { op: 'setTopic', cardId: 'c2', topicId: 't1', reason: 'A point of the goal' },
        { op: 'setTopic', cardId: 'c3', topicId: 't1', reason: 'A point of the goal' },
        { op: 'goalToTopic', cardId: 'c1', cardIds: ['c4'], reason: 'The release has parts' }
      ]
    })
    const [board, claude] = await withClaude([answer, NOTHING])
    await board.at(time(9, 0, 5), journalGoals(['Ship release 1.7', 'Onboarding'], DAY, POINTS))
    const add = (title: string): Card => board.board.actions.addCard({ title, column: 'today' })
    add('Review PR #229')
    const analytics = add('Review PR #512')
    add('Release notes')
    await claudeRuns(board, claude, 1)

    // My own topic change: the analytics review moves to a topic I make, and I rename the goal's.
    const onboarding = topicNamed(board.snapshot(), 'Onboarding')
    board.board.actions.createTopic({ name: 'Analytics', cardId: analytics.id })
    board.board.actions.renameTopic({ topicId: onboarding.id, name: 'Onboarding emails' })
    await board.at(time(23, 59, 59) + 999)
    const live = board.snapshot()
    expect(topicShape(live.topics)).toHaveLength(3)
    expect(live.cards.filter((card) => card.topicId).length).toBe(3)
    await board.at(time(9, 0, 0, 27))

    const replay = await board.board.pastDay({ date: DAY, mode: 'replay' })
    expect(replay.skipped).toEqual([])
    expect(topicShape(replay.record?.topics ?? [])).toEqual(topicShape(live.topics))
    expect(membership(replay.record?.cards ?? [])).toEqual(membership(live.cards))

    const saved = await board.board.pastDay({ date: DAY, mode: 'saved' })
    expect(topicShape(saved.record?.topics ?? [])).toEqual(topicShape(live.topics))
    expect(membership(saved.record?.cards ?? [])).toEqual(membership(live.cards))
  })
})
