import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BuilderEvent, BuilderSubmitSourceRequest } from '@shared/builder'
import { SourceDefinition } from '@shared/pipeline'
import { parseFrontmatter } from '../routines/frontmatter'
import { readSources } from './definitions'
import { builderPaths, loadSystemPrompt } from './prompts'
import { BuilderService } from './service'
import { GIT_ENV, builderHarness, sourceMd, type BuilderHarness } from './testSupport'

beforeAll(() => {
  for (const [key, value] of Object.entries(GIT_ENV)) vi.stubEnv(key, value)
})

let h: BuilderHarness
let builder: BuilderService
let events: BuilderEvent[]
let changed: number

afterEach(async () => {
  builder?.dispose()
  await h?.cleanup()
})

async function setup(): Promise<void> {
  h = await builderHarness([
    { match: 'I saved the source', fixtures: ['builder-question'] },
    { match: 'I saved the routine', fixtures: ['builder-question'] },
    { match: 'Go on', fixtures: ['builder-question'] }
  ])
  events = []
  changed = 0
  const paths = builderPaths({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
  builder = new BuilderService({
    repo: h.repo,
    guard: h.guard,
    claude: h.claude,
    rebuildCatalog: async () => undefined,
    systemPrompt: () => loadSystemPrompt(paths, h.root),
    emit: (_sessionId, event) => events.push(event),
    definitionsChanged: () => {
      changed += 1
    },
    retroRuns: async () => [],
    model: 'opus',
    turnTimeoutMs: 20_000
  })
}

function mentions(patch: Partial<SourceDefinition> = {}): SourceDefinition {
  return SourceDefinition.parse({
    title: 'Slack mentions',
    description: 'Messages that mention me, with links.',
    period: 'day',
    reuse: 'period',
    tools: ['mcp__slack__search'],
    ask: 'Every Slack message that mentions me in the period.',
    ...patch
  })
}

function request(patch: Partial<BuilderSubmitSourceRequest> = {}): BuilderSubmitSourceRequest {
  return {
    sourceId: 'slack-mentions',
    isNew: true,
    definition: mentions(),
    askClaude: false,
    ...patch
  }
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: h.root, encoding: 'utf8' })
}

/** A saved slack-mentions source with its prompt, as if a chat had written it. */
async function savedMentions(patch: Partial<SourceDefinition> = {}): Promise<void> {
  const { title, description, reuse, tools, ask, kind } = mentions(patch)
  const frontmatter = { title, description, reuse, tools, ask, kind }
  await h.put('sources/slack-mentions/source.md', sourceMd('slack', frontmatter))
  await h.repo.commitDefinitions('Add source slack-mentions')
}

describe('source form', () => {
  it('writes source.md for a new source and opens a chat that writes its prompt', async () => {
    await setup()
    const result = await builder.submitSource(request())
    await result.turn

    const written = parseFrontmatter(await h.read('sources/slack-mentions/source.md'))
    expect(SourceDefinition.parse(written.data)).toEqual(mentions())
    expect(written.body).toBe('')
    expect(result).toMatchObject({ outcome: 'chat', cwd: h.root })
    expect(result.outcome === 'chat' && result.tasks).toEqual([
      {
        reason: 'new',
        file: 'source.md',
        text: 'Source `slack-mentions` is new: write its prompt in the body of `source.md` from its Ask text.'
      }
    ])
    const [first] = await h.calls()
    expect(first.prompt).toContain(
      'I saved the source `slack-mentions` ("Slack mentions") with the form.'
    )
    expect(first.prompt).toContain('### sources/slack-mentions/source.md')
    expect(first.prompt).toContain('ask: Every Slack message that mentions me in the period.')
    expect(events[0]).toEqual({
      type: 'user',
      text: 'Build the source slack-mentions:\n- Source `slack-mentions` is new: write its prompt in the body of `source.md` from its Ask text.'
    })
    expect(git('log', '-1', '--format=%s').trim()).toBe('Set up routines folder')
    expect(changed).toBeGreaterThan(0)
  })

  it('commits with no chat when only what it collects changed, and keeps the prompt', async () => {
    await setup()
    await savedMentions()

    const result = await builder.submitSource(
      request({ isNew: false, definition: mentions({ reuse: 'never' }) })
    )

    expect(result).toEqual({
      outcome: 'saved',
      committed: true,
      message: 'Update source slack-mentions'
    })
    const written = parseFrontmatter(await h.read('sources/slack-mentions/source.md'))
    expect(written.data).toMatchObject({ reuse: 'never' })
    expect(written.body).toBe('READ:slack Collect my slack activity.')
    expect(git('status', '--porcelain').trim()).toBe('')
    expect(await h.calls()).toHaveLength(0)
  })

  it('opens a chat when the Ask or the kind changed', async () => {
    await setup()
    await savedMentions()

    const asked = await builder.submitSource(
      request({ isNew: false, definition: mentions({ ask: 'Only direct messages.' }) })
    )
    await asked.turn
    expect(asked.outcome === 'chat' && asked.tasks.map((t) => t.text)).toEqual([
      'Source `slack-mentions` has a new Ask text: update its prompt in `source.md` to match it.'
    ])
    if (asked.outcome !== 'chat') throw new Error('expected a chat')

    const script = await builder.submitSource(
      request({
        isNew: false,
        sessionId: asked.sessionId,
        definition: mentions({ kind: 'script' })
      })
    )
    await script.turn
    expect(script).toMatchObject({ outcome: 'chat', sessionId: asked.sessionId })
    expect(script.outcome === 'chat' && script.tasks.map((t) => t.text)).toEqual([
      'Source `slack-mentions` is now a script source: write `run.sh` from its Ask text.'
    ])
    expect((await h.calls()).at(-1)?.prompt).toContain(
      '[Daybreak: I changed the source `slack-mentions` in the form.'
    )
  })

  it('opens a chat for a script source whose run.sh is missing', async () => {
    await setup()
    await savedMentions({ kind: 'script' })

    const result = await builder.submitSource(
      request({ isNew: false, definition: mentions({ kind: 'script' }) })
    )
    await result.turn

    expect(result.outcome === 'chat' && result.tasks).toEqual([
      {
        reason: 'file-missing',
        file: 'run.sh',
        text: 'Source `slack-mentions` has no `run.sh`, or it is empty: write it from its Ask text.'
      }
    ])
  })

  it('refuses a taken id and a broken definition, and writes nothing', async () => {
    await setup()
    await savedMentions()
    const before = await h.read('sources/slack-mentions/source.md')

    expect(await builder.submitSource(request())).toEqual({
      outcome: 'problems',
      problems: ['A source with the id "slack-mentions" already exists.']
    })
    expect(
      await builder.submitSource(
        request({ isNew: false, definition: { ...mentions(), reuse: 'month' as never } })
      )
    ).toMatchObject({ outcome: 'problems', problems: [expect.stringMatching(/^reuse: /)] })
    expect(await h.read('sources/slack-mentions/source.md')).toBe(before)
  })
})

describe('discarding changes', () => {
  it('puts back the saved files of one source, removes its new files and closes its chat', async () => {
    await setup()
    await savedMentions()
    await h.put('sources/other/source.md', sourceMd('other'))
    const chat = await builder.submitSource(
      request({ isNew: false, definition: mentions({ ask: 'Only direct messages.' }) })
    )
    await chat.turn
    if (chat.outcome !== 'chat') throw new Error('expected a chat')
    await h.put('sources/slack-mentions/run.sh', '#!/bin/sh\necho hi\n')
    await h.put('sources/slack-mentions/notes/draft.md', 'notes')

    expect(
      await builder.discard({
        target: { kind: 'source', id: 'slack-mentions' },
        sessionId: chat.sessionId
      })
    ).toEqual({ outcome: 'restored' })

    expect(parseFrontmatter(await h.read('sources/slack-mentions/source.md')).data).toMatchObject({
      ask: 'Every Slack message that mentions me in the period.'
    })
    expect(existsSync(join(h.root, 'sources/slack-mentions/run.sh'))).toBe(false)
    expect(existsSync(join(h.root, 'sources/slack-mentions/notes'))).toBe(false)
    // Only that source: another unsaved source stays.
    expect(existsSync(join(h.root, 'sources/other/source.md'))).toBe(true)
    expect(() => builder.send(chat.sessionId, 'hi')).toThrow('No builder chat')
  })

  it('deletes a source that was never saved', async () => {
    await setup()
    const chat = await builder.submitSource(request())
    await chat.turn

    expect(await builder.discard({ target: { kind: 'source', id: 'slack-mentions' } })).toEqual({
      outcome: 'deleted'
    })
    expect(existsSync(join(h.root, 'sources/slack-mentions'))).toBe(false)
    expect(git('status', '--porcelain').trim()).toBe('')
  })
})

describe('form drafts', () => {
  async function fileHash(): Promise<string> {
    const { entries } = await readSources(h.root)
    return entries.find((s) => s.id === 'slack-mentions')?.hash ?? ''
  }

  /** A saved source with its chat open, as after "Ask Claude anyway". */
  async function openChat(): Promise<string> {
    await savedMentions()
    const result = await builder.submitSource(request({ isNew: false, askClaude: true }))
    await result.turn
    if (result.outcome !== 'chat') throw new Error('expected a chat')
    return result.sessionId
  }

  it('writes my form edits to disk with no commit, so the chat Save commits them', async () => {
    await setup()
    const sessionId = await openChat()

    const result = await builder.writeDraft({
      target: { kind: 'source', id: 'slack-mentions' },
      definition: mentions({ kind: 'script', tools: [] }),
      expectedHash: await fileHash(),
      sessionId
    })

    expect(result).toEqual({ outcome: 'written', hash: await fileHash() })
    const written = parseFrontmatter(await h.read('sources/slack-mentions/source.md'))
    expect(written.data).toMatchObject({ kind: 'script' })
    expect(written.body).toBe('READ:slack Collect my slack activity.')
    expect(git('status', '--porcelain').trim()).toBe('M sources/slack-mentions/source.md')
    expect(changed).toBeGreaterThan(0)

    await builder.send(sessionId, 'Go on').turn
    const prompt = (await h.calls()).at(-1)?.prompt ?? ''
    expect(prompt).toContain('I changed the source `slack-mentions` in the form.')
    expect(prompt).toContain('Source `slack-mentions` is now a script source: write `run.sh`')
    expect(prompt).toContain('kind: script')
  })

  it('tells the chat only about the newest form edit', async () => {
    await setup()
    const sessionId = await openChat()
    const target = { kind: 'source', id: 'slack-mentions' } as const
    await builder.writeDraft({
      target,
      definition: mentions({ title: 'First edit' }),
      expectedHash: await fileHash(),
      sessionId
    })
    await builder.writeDraft({
      target,
      definition: mentions({ title: 'Second edit' }),
      expectedHash: await fileHash(),
      sessionId
    })

    await builder.send(sessionId, 'Go on').turn
    const prompt = (await h.calls()).at(-1)?.prompt ?? ''
    expect(prompt.split('in the form.')).toHaveLength(2)
    expect(prompt).toContain('title: Second edit')
    expect(prompt).not.toContain('title: First edit')
  })

  it('writes nothing when the file changed since the form saw it', async () => {
    await setup()
    await savedMentions()
    const old = await fileHash()
    await h.put(
      'sources/slack-mentions/source.md',
      sourceMd('slack', { ...mentions(), tools: ['mcp__slack__read'] })
    )

    const result = await builder.writeDraft({
      target: { kind: 'source', id: 'slack-mentions' },
      definition: mentions({ title: 'Mine' }),
      expectedHash: old
    })

    expect(result).toEqual({ outcome: 'conflict' })
    const written = parseFrontmatter(await h.read('sources/slack-mentions/source.md'))
    expect(written.data).toMatchObject({ tools: ['mcp__slack__read'] })
  })

  it('writes nothing while the chat is answering', async () => {
    await setup()
    const sessionId = await openChat()
    const before = await h.read('sources/slack-mentions/source.md')
    const { turn } = builder.send(sessionId, 'Go on')

    const result = await builder.writeDraft({
      target: { kind: 'source', id: 'slack-mentions' },
      definition: mentions({ title: 'Mine' }),
      expectedHash: await fileHash(),
      sessionId
    })
    await turn

    expect(result).toEqual({ outcome: 'busy' })
    expect(await h.read('sources/slack-mentions/source.md')).toBe(before)
  })
})
