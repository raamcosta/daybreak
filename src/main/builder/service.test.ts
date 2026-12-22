import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import type { BuilderEvent, BuilderSubmitRequest, RetroScope } from '@shared/builder'
import { RoutineDefinition } from '@shared/pipeline'
import { parseFrontmatter } from '../routines/frontmatter'
import { writeCatalog } from './catalog'
import { mcpLister } from './mcp'
import { builderPaths, loadSystemPrompt } from './prompts'
import { registerBuilderIpc } from './ipc'
import { BuilderService, commitMessage } from './service'
import { GIT_ENV, builderHarness, sourceMd, type BuilderHarness } from './testSupport'

beforeAll(() => {
  for (const [key, value] of Object.entries(GIT_ENV)) vi.stubEnv(key, value)
})

let h: BuilderHarness
let builder: BuilderService
let events: BuilderEvent[]
let retroScopes: RetroScope[]
let retroRunsToGive: string[]
/** Catalog writes a save leaves running; the folder can only go once they are done. */
let catalogs: Promise<unknown>[] = []

afterEach(async () => {
  builder?.dispose()
  await Promise.allSettled(catalogs)
  catalogs = []
  await h?.cleanup()
})

async function setup(): Promise<void> {
  h = await builderHarness([
    { match: 'I saved the routine', fixtures: ['builder-question'] },
    { match: 'MORE', fixtures: ['builder-question'] },
    { match: 'do a retro', fixtures: ['builder-question'] }
  ])
  events = []
  retroScopes = []
  retroRunsToGive = ['2026-11-06', '2026-11-05']
  const paths = builderPaths({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
  const mcpServers = mcpLister({
    claude: h.claude,
    timeoutMs: 10_000,
    cacheMs: 0,
    now: () => new Date()
  })
  builder = new BuilderService({
    repo: h.repo,
    guard: h.guard,
    claude: h.claude,
    rebuildCatalog: () => {
      const catalog = writeCatalog({
        repo: h.repo,
        mcpServers,
        skillsRoot: join(h.root, 'no-skills')
      })
      catalogs.push(catalog)
      return catalog
    },
    systemPrompt: () => loadSystemPrompt(paths, h.root),
    emit: (_sessionId, event) => events.push(event),
    definitionsChanged: () => undefined,
    retroRuns: async (routineId, scope) => {
      retroScopes.push(scope)
      return retroRunsToGive.map((forDate) => ({
        forDate,
        state: 'done',
        dir: join(h.root, 'runs', forDate, routineId, '0900-abcd')
      }))
    },
    model: 'opus',
    turnTimeoutMs: 20_000
  })
  await h.put('sources/github/source.md', sourceMd('github', { reuse: 'period' }))
  await h.repo.commitDefinitions('Add github')
}

/** A standup: my GitHub activity, a draft, a gate, a post to Slack, and the report. */
function standup(patch: Partial<z.input<typeof RoutineDefinition>> = {}): RoutineDefinition {
  return RoutineDefinition.parse({
    title: 'Standup',
    description: 'Writes and posts my standup.',
    schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '09:00' },
    model: 'opus',
    retro: 'weekly',
    steps: [
      { id: 'activity', type: 'source', sources: ['github'], ask: 'What I did yesterday.' },
      {
        id: 'draft',
        type: 'agent',
        prompt: 'draft.md',
        inputs: ['activity'],
        ask: 'Write my standup from my activity.'
      },
      { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
      {
        id: 'post',
        type: 'agent',
        prompt: 'post.md',
        write: true,
        inputs: ['approve'],
        ask: 'Post the approved standup in #team.'
      },
      { id: 'report', type: 'report', show: ['draft'], focus: 'What I posted.' }
    ],
    ...patch
  })
}

function request(patch: Partial<BuilderSubmitRequest> = {}): BuilderSubmitRequest {
  return { routineId: 'standup', isNew: true, definition: standup(), askClaude: false, ...patch }
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: h.root, encoding: 'utf8' })
}

/** Saves the standup with all its files, as if a chat had built them. */
async function savedStandup(): Promise<void> {
  const result = await builder.submit(request())
  await result.turn
  await h.put('routines/standup/draft.md', 'Write the standup.')
  await h.put('routines/standup/post.md', 'Post it.')
  if (result.outcome !== 'chat') throw new Error('expected a chat')
  await builder.save(result.sessionId)
  events = []
}

describe('a retro I start myself', () => {
  it('opens a chat about the routine that looks at the runs I chose', async () => {
    await setup()
    await savedStandup()
    const scope: RetroScope = { kind: 'period', from: '2026-11-01', to: '2026-11-06' }

    const result = await builder.startRetro({ routineId: 'standup', scope })
    await result.turn

    expect(retroScopes).toEqual([scope])
    expect(result).toMatchObject({ cwd: h.root, runs: 2 })
    const call = (await h.calls()).at(-1)
    expect(call?.prompt).toContain('do a retro of my routine `standup` ("Standup")')
    expect(call?.prompt).toContain(`- 2026-11-05 (done): \`${join(h.root, 'runs/2026-11-05')}`)
    expect(call?.prompt).toContain('Do not write any file until I agree.')
    expect(events[0]).toEqual({
      type: 'user',
      text: 'Retro of the routine standup: 2 runs (2026-11-05 to 2026-11-06).'
    })
    // The chat goes on like any builder chat.
    builder.send(result.sessionId, 'MORE')
    await builder.idle(result.sessionId)
    const [, second] = (await h.calls()).slice(-2)
    expect(h.flag(second, '--resume')).toBeDefined()
  })

  it('refuses a period with no runs', async () => {
    await setup()
    await savedStandup()
    retroRunsToGive = []
    await expect(
      builder.startRetro({
        routineId: 'standup',
        scope: { kind: 'period', from: '2026-01-01', to: '2026-01-02' }
      })
    ).rejects.toThrow('No runs of this routine in that period')
  })
})

describe('builder form', () => {
  it('writes routine.md for a new routine and opens a chat with what to build', async () => {
    await setup()
    const result = await builder.submit(request())
    await result.turn

    const written = parseFrontmatter(await h.read('routines/standup/routine.md'))
    expect(RoutineDefinition.parse(written.data)).toEqual(standup())
    expect(written.body).toBe('Writes and posts my standup.')
    expect(await h.read('routines/standup/routine.md')).toContain(
      "  days: [mon, tue, wed, thu, fri]\n  time: '09:00'\n"
    )
    expect(await h.read('routines/standup/routine.md')).toContain(
      '  - id: draft\n    type: agent\n    prompt: draft.md\n    inputs: [activity]\n'
    )

    expect(result).toMatchObject({ outcome: 'chat', cwd: h.root })
    expect(result.outcome === 'chat' && result.tasks).toEqual([
      {
        stepId: 'draft',
        reason: 'new',
        file: 'draft.md',
        text: 'Step `draft` is new: write the prompt `draft.md` from its Ask text.'
      },
      {
        stepId: 'approve',
        reason: 'new',
        text: 'Step `approve` is a new approve gate: make sure the step before it writes `things.json`.'
      },
      expect.objectContaining({ stepId: 'post', reason: 'new', file: 'post.md' })
    ])

    const [first] = await h.calls()
    expect(first.prompt).toContain('I saved the routine `standup` ("Standup") with the form.')
    expect(first.prompt).toContain(
      '- Step `post` is new: write the prompt `post.md` from its Ask text.'
    )
    expect(first.prompt).toContain('Post the approved standup in #team.')
    expect(h.flag(first, '--settings')).toContain(`Write(${join(h.root, 'routines')})`)
    expect(events[0]).toEqual({
      type: 'user',
      text: expect.stringMatching(/^Build the routine standup:\n- Step `draft` is new/)
    })
    expect(git('log', '-1', '--format=%s').trim()).toBe('Add github')
    expect(await h.read('CATALOG.md')).toContain('### `standup` — Standup')
  })

  // It runs git several times, which on a busy machine can take longer than the 5 s default.
  it('commits with no chat when only the schedule changed', async () => {
    await setup()
    await savedStandup()
    const callsBefore = (await h.calls()).length

    const result = await builder.submit(
      request({
        isNew: false,
        definition: standup({ schedule: { days: ['mon', 'wed'], time: '10:30' } })
      })
    )

    expect(result).toEqual({
      outcome: 'saved',
      committed: true,
      message: 'Update routine standup'
    })
    expect(git('log', '-1', '--format=%s').trim()).toBe('Update routine standup')
    expect(git('status', '--porcelain').trim()).toBe('')
    expect(await h.read('routines/standup/routine.md')).toContain("time: '10:30'")
    expect(await h.calls()).toHaveLength(callsBefore)
  }, 20_000)

  it('opens a chat when an Ask text changed or a file is missing', async () => {
    await setup()
    await savedStandup()
    const definition = standup()
    const draft = definition.steps[1]
    if ('parallel' in draft || draft.type !== 'agent') throw new Error('expected the draft agent')
    draft.ask = 'Write my standup in three bullets.'
    await rm(join(h.root, 'routines/standup/post.md'))

    const changed = await builder.submit(request({ isNew: false, definition }))
    await changed.turn
    expect(changed.outcome === 'chat' && changed.tasks.map((t) => t.text)).toEqual([
      'Step `draft` has a new Ask text: update `draft.md` to match it.',
      'Step `post` names `post.md`, which is missing: write it from its Ask text.'
    ])
  })

  it('opens a chat for the steps that read a source step whose sources changed', async () => {
    await setup()
    await savedStandup()
    await h.put('sources/slack/source.md', sourceMd('slack'))
    await h.repo.commitDefinitions('Add slack')
    const definition = standup()
    const activity = definition.steps[0]
    if ('parallel' in activity || activity.type !== 'source') throw new Error('expected a source')
    activity.sources = ['github', 'slack']

    const result = await builder.submit(request({ isNew: false, definition }))
    await result.turn

    expect(result.outcome === 'chat' && result.tasks).toEqual([
      {
        stepId: 'draft',
        reason: 'sources-changed',
        file: 'draft.md',
        text: 'Step `draft` reads `activity`, which now also has `slack`: update `draft.md` to use it.'
      }
    ])
  })

  it('opens a chat when I ask, even with nothing to build', async () => {
    await setup()
    await savedStandup()
    const anyway = await builder.submit(request({ isNew: false, askClaude: true }))
    await anyway.turn
    expect(anyway).toMatchObject({ outcome: 'chat', tasks: [] })
    expect((await h.calls()).at(-1)?.prompt).toContain('Nothing is missing.')
  })

  it('sends a second submit to the open chat', async () => {
    await setup()
    const first = await builder.submit(request())
    await first.turn
    if (first.outcome !== 'chat') throw new Error('expected a chat')

    const again = await builder.submit(
      request({
        isNew: false,
        sessionId: first.sessionId,
        definition: standup({ title: 'Morning standup' })
      })
    )
    await again.turn

    expect(again).toMatchObject({ outcome: 'chat', sessionId: first.sessionId })
    const [, second] = await h.calls()
    expect(h.flag(second, '--resume')).toBe(h.flag((await h.calls())[0], '--session-id'))
    expect(second.prompt).toContain('[Daybreak: I changed the routine `standup` in the form.')
  })

  it('refuses a taken id, an unknown source and a broken step list, and writes nothing', async () => {
    await setup()
    await savedStandup()
    const before = await h.read('routines/standup/routine.md')

    expect(await builder.submit(request())).toEqual({
      outcome: 'problems',
      problems: ['A routine with the id "standup" already exists.']
    })
    const unknown = standup()
    unknown.steps[0] = { id: 'activity', type: 'source', sources: ['jira'], inputs: [] }
    expect(await builder.submit(request({ isNew: false, definition: unknown }))).toEqual({
      outcome: 'problems',
      problems: ['Step "activity" reads an unknown source: jira.']
    })
    const broken = { ...standup(), steps: standup().steps.slice(0, 2) }
    expect(await builder.submit(request({ isNew: false, definition: broken }))).toEqual({
      outcome: 'problems',
      problems: ['steps: The last step must be a report step.']
    })
    expect(await h.read('routines/standup/routine.md')).toBe(before)
  })
})

describe('builder chat', () => {
  it('shows problems after a turn, refuses to save, then saves what the chat wrote', async () => {
    await setup()
    const script = standup()
    script.steps.splice(1, 0, {
      id: 'check',
      type: 'script',
      run: 'check.sh',
      write: false,
      inputs: [],
      ask: 'Count my PRs.'
    })
    const wrote = await h.fixture(
      'wrote',
      {
        'routines/standup/draft.md': 'Write the standup.',
        'routines/standup/check.sh': 'echo 3'
      },
      'I wrote draft.md and check.sh.'
    )
    const fixed = await h.fixture(
      'fixed',
      {
        'routines/standup/post.md': 'Post it.',
        'routines/standup/check.sh': '#!/bin/sh\necho 3\n'
      },
      'Fixed.'
    )
    await h.setRoutes([
      { match: 'I saved the routine', fixtures: [wrote] },
      { match: 'Fix them', fixtures: [fixed] }
    ])

    const result = await builder.submit(request({ definition: script }))
    await result.turn
    if (result.outcome !== 'chat') throw new Error('expected a chat')
    const validation = events.findLast((e) => e.type === 'validation')
    expect(validation?.type === 'validation' && validation.problems.map((p) => p.message)).toEqual([
      'step check: check.sh must start with a shebang line, e.g. #!/bin/sh',
      'step post: post.md is missing'
    ])
    await expect(builder.save(result.sessionId)).rejects.toThrow('Fix these first')

    builder.send(result.sessionId, 'Fix them please')
    await builder.idle(result.sessionId)
    expect((await h.calls()).at(-1)?.prompt).toContain('the files you wrote have problems')

    expect(await builder.save(result.sessionId)).toEqual({
      committed: true,
      message: 'Add routine standup'
    })
    expect(git('status', '--porcelain').trim()).toBe('')
    expect(statSync(join(h.root, 'routines/standup/check.sh')).mode & 0o111).not.toBe(0)
    expect(events).toContainEqual({
      type: 'saved',
      committed: true,
      message: 'Add routine standup'
    })
  })
})

describe('builder IPC', () => {
  it('lists definitions, submits the form, sends messages and checks requests', async () => {
    await setup()
    await h.put('routines/old/routine.md', '---\ntitle: Old\n---\n')
    const listeners = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> => {
      const listener = listeners.get(channel)
      if (!listener) throw new Error(`No handler for ${channel}`)
      return listener({} as IpcMainInvokeEvent, ...args)
    }
    registerBuilderIpc({ handle: (channel, listener) => listeners.set(channel, listener) }, builder)

    expect(await invoke('builder:definitions')).toMatchObject({
      sources: { entries: [{ id: 'github', definition: { reuse: 'period' } }], errors: [] },
      routines: { entries: [], errors: [{ id: 'old' }] }
    })
    const started = (await invoke('builder:submit', request())) as { sessionId: string }
    expect(started).toMatchObject({ outcome: 'chat', sessionId: expect.any(String), cwd: h.root })
    expect(started).not.toHaveProperty('turn')
    await builder.idle(started.sessionId)
    expect(await invoke('builder:send', { sessionId: started.sessionId, text: 'MORE' })).toBe(
      undefined
    )
    await builder.idle(started.sessionId)
    expect(await h.calls()).toHaveLength(2)

    await expect(invoke('builder:submit', request({ routineId: '../etc' }))).rejects.toThrow()
    await expect(invoke('builder:send', { sessionId: 'nope', text: 'hi' })).rejects.toThrow(
      'No builder chat'
    )
    expect(existsSync(join(h.root, 'routines/etc'))).toBe(false)
  })
})

describe('commit messages', () => {
  it('names the routine, or the sources when no routine changed', () => {
    expect(commitMessage([{ kind: 'routine', id: 'journal', state: 'changed' }])).toBe(
      'Update routine journal'
    )
    expect(commitMessage([{ kind: 'source', id: 'slack', state: 'new' }])).toBe('Add source slack')
    expect(
      commitMessage([
        { kind: 'routine', id: 'journal', state: 'new' },
        { kind: 'source', id: 'slack', state: 'new' }
      ])
    ).toBe('Add routine journal with source slack')
  })
})
