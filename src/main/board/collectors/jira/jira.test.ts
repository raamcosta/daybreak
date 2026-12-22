import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { startClaudeRun } from '../../../claude'
import { pollWorld } from '../poller/testSupport'
import { stateFilePath } from '../poller'
import { createJiraCollector, jiraPrompt } from '.'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const MINUTE = 60 * 1000

describe('Jira poller', () => {
  it('emits an issue when its status or summary changed, not on every update', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'board-jira-poll'
    const jira = createJiraCollector({ dataDir: world.dataDir, host: world.host })
    jira.start(world.ctx)
    await jira.idle()

    expect(world.emitted).toHaveLength(2)
    expect(world.emitted[0]).toMatchObject({
      source: 'jira',
      kind: 'issue',
      ts: Date.parse('2026-11-26T10:12:00.000Z'),
      keys: ['ticket:ABC-101'],
      payload: {
        key: 'ABC-101',
        statusCategory: 'in_progress',
        parent: { key: 'ABC-700', summary: 'Activity board', type: 'Epic' }
      }
    })
    expect(world.emitted[1].payload).toMatchObject({
      key: 'ABC-800',
      statusCategory: 'todo',
      parent: null
    })

    // ABC-101 was only updated (a comment); ABC-800 went to Done.
    world.fixture = 'board-jira-poll-changed'
    world.clock.advance(15 * MINUTE)
    await jira.idle()
    expect(world.emitted).toHaveLength(3)
    expect(world.emitted[2]).toMatchObject({
      keys: ['ticket:ABC-800'],
      payload: { status: 'Done', statusCategory: 'done' }
    })
    expect(jira.status().message).toBe('Checked just now · 1 changed · 18 s · 36k tokens')
    jira.stop()
  })

  it('remembers what it sent and the site across a restart', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'board-jira-poll'
    const first = createJiraCollector({ dataDir: world.dataDir, host: world.host })
    first.start(world.ctx)
    await first.idle()
    first.stop()

    const prompts: string[] = []
    const again = createJiraCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        prompts.push(options.prompt)
        throw new Error('stop here')
      }
    })
    world.clock.advance(MINUTE)
    again.start(world.ctx)
    await again.idle()
    again.stop()
    expect(prompts[0]).toContain("The Atlassian site's cloudId is `cloud-123`")
    expect(prompts[0]).toContain('updated >= "2026-11-26 11:55"')

    const state = JSON.parse(readFileSync(stateFilePath(world.dataDir, 'jira'), 'utf8'))
    expect(state).toMatchObject({ cloudId: 'cloud-123', lastPollAt: NOON })
    expect(Object.keys(state.issues)).toEqual(['ABC-101', 'ABC-800'])
  })

  it('allows the Jira tools under each tool prefix in settings', async () => {
    const world = pollWorld(NOON, { jiraToolPrefixes: ['mcp__atlassian__', 'mcp__my-jira__'] })
    const allowed: string[] = []
    const jira = createJiraCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        allowed.push(...(options.allowedTools ?? []))
        throw new Error('stop here')
      }
    })
    jira.start(world.ctx)
    await jira.idle()
    jira.stop()
    expect(allowed).toEqual([
      'ToolSearch',
      'mcp__atlassian__getAccessibleAtlassianResources',
      'mcp__atlassian__searchJiraIssuesUsingJql',
      'mcp__my-jira__getAccessibleAtlassianResources',
      'mcp__my-jira__searchJiraIssuesUsingJql'
    ])
  })

  it('looks up the site when it does not know it yet', () => {
    const prompt = jiraPrompt({
      since: NOON,
      cloudId: null,
      firstToday: false,
      linked: [],
      unseen: []
    })
    expect(prompt).toContain('call `getAccessibleAtlassianResources` once')
    // The epic is read too, for Claude to group cards into topics with.
    expect(prompt).toContain('`fields: ["summary","status","updated","parent"]`')
    expect(prompt).toContain('updated >= "2026-11-26 12:00"')
  })

  it('takes all my open issues on the first poll of the day, then only changed ones', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'board-jira-poll'
    const prompts: string[] = []
    const jira = createJiraCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        prompts.push(options.prompt)
        return startClaudeRun(options)
      }
    })
    jira.start(world.ctx)
    await jira.idle()
    world.clock.advance(15 * MINUTE)
    await jira.idle()
    jira.stop()

    expect(prompts[0]).toContain(
      'assignee = currentUser() AND (updated >= "2026-11-26 00:00" OR statusCategory != Done)'
    )
    expect(prompts[1]).toContain('assignee = currentUser() AND updated >= "2026-11-26 11:55"')
    expect(prompts[1]).not.toContain('statusCategory != Done')
  })

  it('asks about the tickets on open cards, the ones it never saw whatever their date', async () => {
    const world = pollWorld(NOON)
    world.fixture = 'board-jira-poll'
    world.links = [
      'ticket:ABC-456',
      'ticket:ABC-101',
      'pr:https://github.com/example/app/pull/7',
      'ticket:XYZ-217'
    ]
    const prompts: string[] = []
    const jira = createJiraCollector({
      dataDir: world.dataDir,
      host: world.host,
      start: (options) => {
        prompts.push(options.prompt)
        return startClaudeRun(options)
      }
    })
    jira.start(world.ctx)
    await jira.idle()
    world.clock.advance(15 * MINUTE)
    await jira.idle()
    jira.stop()

    expect(prompts[0]).toContain(
      'key in (ABC-456, ABC-101, XYZ-217) AND (updated >= "2026-11-26 00:00" OR key in (ABC-456, ABC-101, XYZ-217))'
    )
    // The first poll saw ABC-101, so it now only counts when it changed.
    expect(prompts[1]).toContain(
      'key in (ABC-456, ABC-101, XYZ-217) AND (updated >= "2026-11-26 11:55" OR key in (ABC-456, XYZ-217))'
    )
    expect(prompts[1]).toContain('If the search fails because a key does not exist')
  })

  it('skips the linked search when no card has a ticket', () => {
    const prompt = jiraPrompt({
      since: NOON,
      cloudId: 'c',
      firstToday: false,
      linked: [],
      unseen: []
    })
    expect(prompt).not.toContain('key in')
  })
})
