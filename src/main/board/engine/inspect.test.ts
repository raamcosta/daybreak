import { afterEach, describe, expect, it } from 'vitest'
import { linkKey, type BoardInspectUpdate } from '@shared/board'
import {
  GHOSTTY,
  REPO,
  SLACK_APP,
  appFocus,
  claudeSession,
  harness,
  herdrFocus,
  pane,
  sessionRepo,
  time,
  type Harness
} from './testHarness'

let h: Harness | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
})

const branch = 'fix/ABC-101-sync-timeout'
const reader = pane({ tabLabel: '1', branch, agentSessionId: 'sess-1' })

describe('what the Board thinks now', () => {
  it('shows a switch while it folds, then the span, its keys, and when focus comes', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(reader))
    await board.at(
      time(9, 0, 5),
      claudeSession({ sessionId: 'sess-1', repos: [sessionRepo(REPO, branch, 3)] })
    )

    let thinking = board.board.actions.inspect(50).thinking
    expect(thinking?.observation).toMatchObject({
      kind: 'me',
      label: `Ghostty · acme-app @ ${branch}`,
      context: { herdr: { tab: '1', pane: 'p1' } }
    })
    expect(thinking?.observation?.matchKeys).toContain(linkKey.branch(REPO, branch))
    expect(thinking?.session).toMatchObject({
      sessionId: 'sess-1',
      prompts: ['Make the Board know what my Claude sessions are about']
    })
    expect(thinking?.focus).toMatchObject({ card: null, dueAt: time(9, 1, 30), settled: false })

    await board.at(time(9, 2))
    thinking = board.board.actions.inspect(50).thinking
    expect(thinking?.focused?.title).toBe('ABC-101 Sync timeout')
    expect(thinking?.span?.card?.title).toBe('ABC-101 Sync timeout')
    expect(thinking?.focus).toMatchObject({ settled: true })

    await board.at(time(9, 10), appFocus(SLACK_APP))
    thinking = board.board.actions.inspect(50).thinking
    expect(thinking?.pending).toMatchObject({ kind: 'me', label: 'Slack', since: time(9, 10) })
    expect(thinking?.pending?.foldsAt).toBe(time(9, 10, 30))
  })

  it('loads the latest events and trail entries, oldest first, up to the limit', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), appFocus(GHOSTTY), herdrFocus(reader))
    await board.at(time(9, 2))

    const all = board.board.actions.inspect(50)
    expect(all.events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['app-focus', 'focus'])
    )
    expect(all.events.map((event) => event.ts)).toEqual(
      [...all.events.map((event) => event.ts)].sort((a, b) => a - b)
    )
    expect(all.trail.map((entry) => entry.text)).toEqual([
      `Created: you've been in Ghostty on ${branch}`,
      `Moved to Focused: you've been in Ghostty on ${branch} for 2 min`
    ])
    expect(all.trail[0].cardTitle).toBe('ABC-101 Sync timeout')
    expect(board.board.actions.inspect(1).events).toHaveLength(1)
  })

  it('pushes new events and trail entries while the window is open, and nothing while closed', async () => {
    const updates: BoardInspectUpdate[] = []
    let open = false
    const board = await harness({
      start: time(9, 0),
      inspector: { open: () => true, active: () => open, push: (update) => updates.push(update) }
    })
    h = board
    await board.at(time(9, 0), appFocus(GHOSTTY))
    board.clock.advance(1000)
    expect(updates).toEqual([])

    open = true
    board.board.actions.inspect(10)
    await board.at(time(9, 0, 10), herdrFocus(reader))
    board.clock.advance(1000)
    const events = updates.flatMap((update) => update.events)
    expect(events.map((event) => event.kind)).toEqual(['focus'])
    expect(updates.at(-1)?.thinking?.pending?.label).toBe(`Ghostty · acme-app @ ${branch}`)

    await board.at(time(9, 2))
    board.clock.advance(1000)
    expect(updates.flatMap((update) => update.trail).map((entry) => entry.text)).toContain(
      `Moved to Focused: you've been in Ghostty on ${branch} for 2 min`
    )
  })
})
