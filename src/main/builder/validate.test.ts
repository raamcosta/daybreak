import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { routineMarkdown } from './definitions'
import { GIT_ENV, builderHarness, sourceMd, type BuilderHarness } from './testSupport'
import { validateDefinitions } from './validate'
import { RoutineDefinition } from '@shared/pipeline'

beforeAll(() => {
  for (const [key, value] of Object.entries(GIT_ENV)) vi.stubEnv(key, value)
})

let h: BuilderHarness
afterEach(async () => {
  await h?.cleanup()
})

const daily = RoutineDefinition.parse({
  title: 'Daily',
  description: 'Daily',
  schedule: { days: ['mon'], time: '08:00' },
  steps: [
    { id: 'github', type: 'source', sources: ['github'] },
    { id: 'sum-up', type: 'agent', prompt: 'sum-up.md', inputs: ['github'] },
    { id: 'report', type: 'report' }
  ]
})

async function messages(): Promise<string[]> {
  const problems = await validateDefinitions(h.root, await h.repo.changedDefinitions())
  return problems.map((p) => `${p.kind} ${p.id}: ${p.message}`)
}

describe('definition checks', () => {
  it('accepts a routine whose sources and prompt files exist', async () => {
    h = await builderHarness([])
    await h.put('sources/github/source.md', sourceMd('github'))
    await h.put('routines/daily/routine.md', routineMarkdown(daily))
    await h.put('routines/daily/sum-up.md', 'Sum up my day.')
    expect(await messages()).toEqual([])
  })

  it('checks a routine again when a source it reads is deleted', async () => {
    h = await builderHarness([])
    await h.put('sources/github/source.md', sourceMd('github'))
    await h.put('routines/daily/routine.md', routineMarkdown(daily))
    await h.put('routines/daily/sum-up.md', 'Sum up my day.')
    await h.repo.commitDefinitions('Add daily')
    await rm(join(h.root, 'sources/github'), { recursive: true })
    expect(await messages()).toEqual(['routine daily: step github reads an unknown source: github'])
  })

  it('reports old-format routines, script sources without run.sh and empty prompts', async () => {
    h = await builderHarness([])
    await h.put('sources/slack/source.md', sourceMd('slack', { kind: 'script' }))
    await h.put(
      'sources/jira/source.md',
      '---\ntitle: Jira\ndescription: Jira\nperiod: day\ntools: []\n---\n'
    )
    await h.put('routines/old/routine.md', '---\ntitle: Old\ndescription: Old\n---\nOld.\n')
    expect((await messages()).sort()).toEqual([
      expect.stringMatching(/^routine old: schedule: /),
      'source jira: the prompt (the body of source.md) is empty',
      'source slack: kind is script, but run.sh is missing'
    ])
  })
})
