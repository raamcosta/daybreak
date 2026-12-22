import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ClaudeRunRecord } from '@shared/board'
import { FakeClock } from '../../testSupport'
import { createSlackCollector } from '../slack'
import { jsonIn } from './claudePoll'
import { Poller, PollSkipped, type PollerSpec } from './poller'
import { DEFAULT_LIMIT_BACKOFF_MS, PollSlot } from './slot'
import { pollWorld } from './testSupport'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const MINUTE = 60 * 1000

function countingPoller(
  fail: { next: Error | null } = { next: null },
  gate: { wait: Promise<void> | null } = { wait: null }
): {
  poller: Poller
  polls: () => number
} {
  let polls = 0
  const spec: PollerSpec = {
    id: 'test',
    label: 'Test',
    minutes: (settings) => settings.pollMinutes.github,
    poll: async () => {
      polls++
      if (gate.wait) await gate.wait
      const error = fail.next
      fail.next = null
      if (error) throw error
      return { detail: 'fine' }
    }
  }
  return { poller: new Poller(spec), polls: () => polls }
}

describe('Poller', () => {
  it('polls on start and then every interval while active', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()
    expect(polls()).toBe(1)
    expect(poller.status()).toMatchObject({ state: 'polling', lastPollAt: NOON })

    world.clock.advance(3 * MINUTE - 1)
    await poller.idle()
    expect(polls()).toBe(1)
    world.clock.advance(1)
    await poller.idle()
    expect(polls()).toBe(2)
    expect(poller.status().message).toBe('Checked just now · fine')
    world.clock.advance(2 * MINUTE)
    expect(poller.status().message).toBe('Checked 2 min ago · fine')
    poller.stop()
  })

  it('stops while away or paused, and polls once right after being back', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()

    world.activity.set('away', world.clock.now())
    world.clock.advance(30 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(1)
    expect(poller.status().message).toContain('Waits until you are back')

    world.activity.set('paused', world.clock.now())
    world.clock.advance(30 * MINUTE)
    expect(polls()).toBe(1)

    world.activity.set('active', world.clock.now())
    await poller.idle()
    expect(polls()).toBe(2)
    world.clock.advance(3 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(3)
    poller.stop()
  })

  it('waits out the interval when I come back soon after a poll', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()

    world.activity.set('away', world.clock.now())
    world.clock.advance(1 * MINUTE)
    world.activity.set('active', world.clock.now())
    await poller.idle()
    expect(polls()).toBe(1)

    world.clock.advance(2 * MINUTE - 1)
    await poller.idle()
    expect(polls()).toBe(1)
    world.clock.advance(1)
    await poller.idle()
    expect(polls()).toBe(2)
    poller.stop()
  })

  it('keeps polling after a quick stop and start while a poll runs', async () => {
    const world = pollWorld(NOON)
    let release = (): void => {}
    const gate = {
      wait: new Promise<void>((resolve) => (release = resolve)) as Promise<void> | null
    }
    const { poller, polls } = countingPoller({ next: null }, gate)
    poller.start(world.ctx)
    poller.stop()
    poller.start(world.ctx)
    gate.wait = null
    release()
    await poller.idle()
    expect(polls()).toBe(2)

    world.clock.advance(3 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(3)
    poller.stop()
  })

  it('does not poll on start while away', async () => {
    const world = pollWorld(NOON)
    world.activity.state = 'away'
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    world.clock.advance(10 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(0)
    poller.stop()
  })

  it('shows a failed poll as an error and tries again next interval', async () => {
    const world = pollWorld(NOON)
    const fail = { next: new Error('gh failed: HTTP 502') as Error | null }
    const { poller, polls } = countingPoller(fail)
    poller.start(world.ctx)
    await poller.idle()
    expect(poller.status()).toMatchObject({ state: 'error', message: 'gh failed: HTTP 502' })

    world.clock.advance(3 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(2)
    expect(poller.status().state).toBe('polling')
    poller.stop()
  })

  it('shows a skipped poll as a note, not an error', async () => {
    const world = pollWorld(NOON)
    const fail = { next: new PollSkipped('Usage limit hit') as Error | null }
    const { poller } = countingPoller(fail)
    poller.start(world.ctx)
    await poller.idle()
    expect(poller.status()).toMatchObject({ state: 'polling', message: 'Usage limit hit' })
    poller.stop()
  })

  it('uses a new interval from the settings', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()
    world.ctx.updateSettings({ pollMinutes: { github: 10, slack: 5, jira: 15 } })
    world.clock.advance(9 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(1)
    world.clock.advance(1 * MINUTE)
    await poller.idle()
    expect(polls()).toBe(2)
    poller.stop()
  })

  it('checks now when asked, unless the last check is younger than asked', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()

    world.clock.advance(1 * MINUTE)
    expect(poller.checkNow(2 * MINUTE)).toBe(false)
    expect(polls()).toBe(1)

    world.clock.advance(1 * MINUTE)
    expect(poller.checkNow(2 * MINUTE)).toBe(true)
    await poller.idle()
    expect(polls()).toBe(2)

    expect(poller.checkNow(0)).toBe(true)
    await poller.idle()
    expect(polls()).toBe(3)

    // The next scheduled poll counts from the last check.
    world.clock.advance(3 * MINUTE - 1)
    await poller.idle()
    expect(polls()).toBe(3)
    world.clock.advance(1)
    await poller.idle()
    expect(polls()).toBe(4)
    poller.stop()
  })

  it('shows that it is checking while a poll runs, and does not start a second one', async () => {
    const world = pollWorld(NOON)
    let release = (): void => {}
    const gate: { wait: Promise<void> | null } = {
      wait: new Promise<void>((resolve) => (release = resolve))
    }
    const { poller, polls } = countingPoller(undefined, gate)
    poller.start(world.ctx)
    expect(poller.status().busy).toBe(true)
    expect(poller.checkNow(0)).toBe(false)

    release()
    await poller.idle()
    expect(polls()).toBe(1)
    expect(poller.status().busy).toBe(false)
    poller.stop()
  })

  it('checks when asked while away, since asking means I am here', async () => {
    const world = pollWorld(NOON)
    const { poller, polls } = countingPoller()
    poller.start(world.ctx)
    await poller.idle()
    world.activity.set('away', world.clock.now())
    world.clock.advance(10 * MINUTE)

    expect(poller.checkNow(0)).toBe(true)
    await poller.idle()
    expect(polls()).toBe(2)
    poller.stop()
  })
})

describe('PollSlot', () => {
  it('runs one poll at a time', async () => {
    const slot = new PollSlot({ clock: new FakeClock(NOON), appLimitUntil: () => null })
    const order: string[] = []
    let releaseFirst = (): void => {}
    const first = slot.run(async () => {
      order.push('first started')
      await new Promise<void>((resolve) => (releaseFirst = resolve))
      order.push('first done')
    })
    const second = slot.run(async () => {
      order.push('second started')
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(order).toEqual(['first started'])
    expect(slot.pending).toBe(2)
    releaseFirst()
    await Promise.all([first, second])
    expect(order).toEqual(['first started', 'first done', 'second started'])
    expect(slot.pending).toBe(0)
  })

  it('keeps going after a poll fails', async () => {
    const slot = new PollSlot({ clock: new FakeClock(NOON), appLimitUntil: () => null })
    await expect(slot.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(slot.run(async () => 'ok')).resolves.toBe('ok')
  })

  it('starts nothing while the app or a poll hit the usage limit', async () => {
    const clock = new FakeClock(NOON)
    let appUntil: number | null = NOON + 10 * MINUTE
    const slot = new PollSlot({ clock, appLimitUntil: () => appUntil })
    await expect(slot.run(async () => 'ran')).rejects.toBeInstanceOf(PollSkipped)

    appUntil = null
    await expect(slot.run(async () => 'ran')).resolves.toBe('ran')

    slot.limitHit(undefined)
    expect(slot.limitedUntil()).toBe(NOON + DEFAULT_LIMIT_BACKOFF_MS)
    await expect(slot.run(async () => 'ran')).rejects.toBeInstanceOf(PollSkipped)
    clock.advance(DEFAULT_LIMIT_BACKOFF_MS)
    await expect(slot.run(async () => 'ran')).resolves.toBe('ran')
  })
})

describe('Claude polls and the usage limit', () => {
  it('starts no claude run while the app is at its usage limit', async () => {
    const world = pollWorld(NOON)
    world.appLimitUntil = NOON + 60 * MINUTE
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()
    expect(world.claudeRuns).toBe(0)
    expect(slack.status().state).toBe('polling')
    expect(slack.status().message).toMatch(/^Usage limit hit, checks again after \d\d:\d\d$/)

    world.appLimitUntil = null
    world.clock.advance(5 * MINUTE)
    await slack.idle()
    expect(world.claudeRuns).toBe(1)
    expect(world.emitted).toHaveLength(2)
    slack.stop()
  })

  it('pauses the polls when a poll hits the usage limit', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'usage-limit'
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()
    expect(world.claudeRuns).toBe(1)
    expect(slack.status().state).toBe('polling')
    // The fixture's reset time is in the past, so the default backoff applies.
    expect(world.host.slot.limitedUntil()).toBe(NOON + DEFAULT_LIMIT_BACKOFF_MS)

    world.fixture = 'board-slack-poll'
    world.clock.advance(25 * MINUTE)
    await slack.idle()
    expect(world.claudeRuns).toBe(1)
    world.clock.advance(5 * MINUTE)
    await slack.idle()
    expect(world.claudeRuns).toBe(2)
    expect(world.emitted).toHaveLength(2)
    slack.stop()
  })

  it('shows a failed claude run as an error', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'error-result'
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()
    expect(slack.status().state).toBe('error')
    expect(slack.status().message).toBe('Reached maximum number of turns (1)')
    slack.stop()
  })

  it('reports what each claude run used, and whether it worked', async () => {
    const world = pollWorld(NOON)
    const records: ClaudeRunRecord[] = []
    world.host.onRun((record) => records.push(record))
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()

    world.fixture = 'error-result'
    world.clock.advance(5 * MINUTE)
    await slack.idle()
    world.fixture = 'usage-limit'
    world.clock.advance(5 * MINUTE)
    await slack.idle()
    slack.stop()

    expect(records).toEqual([
      {
        at: NOON,
        kind: 'slack',
        model: 'haiku',
        durationMs: 18200,
        inputTokens: 8,
        outputTokens: 2000,
        cacheReadTokens: 30000,
        cacheWriteTokens: 4000,
        costUsd: 0.004,
        status: 'ok'
      },
      expect.objectContaining({ at: NOON + 5 * MINUTE, kind: 'slack', status: 'failed' }),
      expect.objectContaining({ at: NOON + 10 * MINUTE, kind: 'slack', status: 'skipped' })
    ])
  })

  it('stops a running claude poll when the input stops', async () => {
    const world = pollWorld(NOON)
    const hang = join(world.dataDir, 'hang.ndjson')
    writeFileSync(hang, JSON.stringify({ fake: { hang: true } }))
    world.fixture = hang
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(world.claudeRuns).toBe(1)

    slack.stop()
    await slack.idle()
    expect(world.emitted).toEqual([])
  })

  it('skips the poll when the app has not connected the host (browser mode)', async () => {
    const world = pollWorld(NOON)
    const slack = createSlackCollector({ dataDir: world.dataDir })
    slack.start(world.ctx)
    await slack.idle()
    expect(slack.status().message).toBe('Needs the app (not in browser mode)')
    slack.stop()
  })
})

describe('jsonIn', () => {
  it('finds the JSON in a fenced or chatty answer', () => {
    expect(jsonIn('Here you go:\n```json\n{"messages":[]}\n```')).toEqual({ messages: [] })
    expect(() => jsonIn('No JSON here')).toThrow('no JSON')
  })
})
