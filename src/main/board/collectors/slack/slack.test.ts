import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dayRange, boardDay } from '@shared/board'
import { pollWorld } from '../poller/testSupport'
import { stateFilePath } from '../poller'
import { MAX_THREADS, createSlackCollector, slackPrompt, threadsToRead } from '.'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const MINUTE = 60 * 1000

describe('Slack poller', () => {
  it('emits each message once, with its keys, and drops bad entries', async () => {
    const world = pollWorld(NOON)
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()

    expect(world.emitted).toHaveLength(2)
    const [dm, reply] = world.emitted
    expect(dm).toMatchObject({
      id: 'slack:D111:1795694400.000100',
      source: 'slack',
      kind: 'message',
      ts: 1795694400000,
      keys: ['slack:https://acme.slack.com/archives/D111/p1795694400000100', 'ticket:ABC-101']
    })
    // A thread reply links to the thread's root.
    expect(reply.keys).toEqual(['slack:https://acme.slack.com/archives/C222/p1795690000000050'])
    expect(slack.status().message).toBe('Checked just now · 2 new · 18 s · 36k tokens')

    world.fixture = 'board-slack-poll-later'
    world.clock.advance(5 * MINUTE)
    await slack.idle()
    expect(world.emitted).toHaveLength(3)
    expect(world.emitted[2]).toMatchObject({ id: 'slack:D333:1795694600.000300', keys: [] })
    expect(slack.status().message).toBe('Checked just now · 1 new · 9 s · 36k tokens')
    slack.stop()
  })

  it('does not emit again after a restart', async () => {
    const world = pollWorld(NOON)
    const first = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    first.start(world.ctx)
    await first.idle()
    first.stop()
    expect(world.emitted).toHaveLength(2)

    world.clock.advance(MINUTE)
    const again = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    again.start(world.ctx)
    await again.idle()
    expect(world.emitted).toHaveLength(2)
    expect(again.status().message).toContain('nothing new')
    again.stop()

    const state = JSON.parse(readFileSync(stateFilePath(world.dataDir, 'slack'), 'utf8'))
    expect(state.lastPollAt).toBe(NOON + MINUTE)
    expect(Object.keys(state.emitted)).toEqual(['D111:1795694400.000100', 'C222:1795694500.000200'])
  })

  it('runs Haiku with only ToolSearch and the Slack search tool, and saves no session', async () => {
    const world = pollWorld(NOON, { slackToolPrefixes: ['mcp__plugin_slack_slack__'] })
    const calls: string[][] = []
    const slack = createSlackCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        calls.push([
          options.model ?? '',
          options.permissionMode ?? '',
          String(options.noSessionPersistence),
          (options.tools ?? []).join(','),
          (options.allowedTools ?? []).join(',')
        ])
        throw new Error('stop here')
      }
    })
    slack.start(world.ctx)
    await slack.idle()
    expect(calls).toEqual([
      [
        'haiku',
        'dontAsk',
        'true',
        'ToolSearch',
        'ToolSearch,mcp__plugin_slack_slack__slack_search_public_and_private'
      ]
    ])
    slack.stop()
  })

  it('also lets Haiku read threads, only when there are threads on the board to read', async () => {
    const world = pollWorld(NOON)
    world.links = ['slack:https://acme.slack.com/archives/C222/p1795690000000050']
    const allowed: string[] = []
    const slack = createSlackCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        allowed.push(...(options.allowedTools ?? []))
        throw new Error('stop here')
      }
    })
    slack.start(world.ctx)
    await slack.idle()
    slack.stop()
    expect(allowed).toEqual([
      'ToolSearch',
      'mcp__plugin_slack_slack__slack_search_public_and_private',
      'mcp__plugin_slack_slack__slack_read_thread',
      'mcp__plugin_slack_slack__slack_read_channel',
      'mcp__claude_ai_Slack__slack_search_public_and_private',
      'mcp__claude_ai_Slack__slack_read_thread',
      'mcp__claude_ai_Slack__slack_read_channel'
    ])
  })

  it('asks from the start of today on the first poll', () => {
    const start = dayRange(boardDay(NOON)).start
    expect(slackPrompt(start)).toContain(`after: "${Math.floor(start / 1000)}"`)
    expect(slackPrompt(start)).toContain('since 2026-11-26 00:00')
  })
  it('searches the mentions of each Slack group I am in', () => {
    const prompt = slackPrompt(NOON, ['S012AB3CD'])
    expect(prompt).toContain('6. query `<@S012AB3CD>`')
    expect(slackPrompt(NOON)).not.toContain('6. query')
  })

  it('marks a message that mentions one of my Slack groups, even when Claude missed it', async () => {
    const world = pollWorld(NOON, { slackGroups: ['S012AB3CD'] })
    world.fixture = 'board-slack-poll-group'
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()
    slack.stop()

    expect(world.emitted[0].payload).toMatchObject({ mentionsMyGroup: true })
  })

  it('reads the threads of open cards in full, and keys each message to its thread', async () => {
    const world = pollWorld(NOON)
    const thread = 'slack:https://acme.slack.com/archives/C222/p1795690000000050'
    const dm = 'slack:https://acme.slack.com/archives/D111/p1795694400000100'
    world.links = [
      thread,
      dm,
      'slack:https://acme.slack.com/archives/C333/p1794000000000100',
      'pr:https://github.com/acme/app/pull/12'
    ]
    world.fixture = 'board-slack-poll-threads'
    const slack = createSlackCollector({ dataDir: world.dataDir, host: world.host })
    slack.start(world.ctx)
    await slack.idle()
    slack.stop()

    expect(world.emitted.map((event) => [event.id, event.keys])).toEqual([
      ['slack:C222:1795694800.000500', [thread]],
      ['slack:D111:1795694900.000600~1795694400.000100', [dm]],
      [
        'slack:C999:1795695000.000700',
        ['slack:https://acme.slack.com/archives/C999/p1795695000000700']
      ]
    ])
  })

  it('lists at most the newest threads on the board, none too old', () => {
    const links = Array.from(
      { length: MAX_THREADS + 2 },
      (_, index) => `slack:https://acme.slack.com/archives/C1/p${1795690000 + index}000100`
    )
    const threads = threadsToRead(
      [...links, 'slack:https://acme.slack.com/archives/C1/p1794000000000100'],
      NOON
    )
    expect(threads).toHaveLength(MAX_THREADS)
    expect(threads[0]).toEqual({
      key: links.at(-1),
      channelId: 'C1',
      ts: `${1795690000 + MAX_THREADS + 1}.000100`
    })

    const prompt = slackPrompt(NOON, [], threads.slice(0, 1))
    expect(prompt).toContain('slack_read_thread')
    expect(prompt).toContain(`message_ts \`${threads[0].ts}\``)
    expect(slackPrompt(NOON)).not.toContain('slack_read_thread')
  })
})
