import { describe, expect, it } from 'vitest'
import { RoutineDefinition, type PipelineEntry } from '@shared/pipeline'
import { buildTasks } from './tasks'

/** A routine that collects data, analyses it, counts it with a script and reports. */
function routine(collect: PipelineEntry[]): RoutineDefinition {
  return RoutineDefinition.parse({
    title: 'Nightly',
    description: 'Checks the night.',
    schedule: { days: ['mon'], time: '08:00' },
    steps: [
      ...collect,
      {
        id: 'analyse',
        type: 'agent',
        prompt: 'analyse.md',
        inputs: ['collect'],
        ask: 'Find what broke.'
      },
      { id: 'count', type: 'script', run: 'count.sh', inputs: ['collect'], ask: 'Count it.' },
      { id: 'report', type: 'report' }
    ]
  })
}

const collect = (...sources: string[]): PipelineEntry => ({
  id: 'collect',
  inputs: [],
  type: 'source',
  sources
})

const texts = (before: RoutineDefinition | undefined, after: RoutineDefinition): string[] =>
  buildTasks(before, after, new Set()).map((t) => t.text)

describe('build tasks for steps that read a source step', () => {
  it('asks every reader to use a source that was added', () => {
    const tasks = buildTasks(
      routine([collect('ci')]),
      routine([collect('ci', 'slack-mentions')]),
      new Set()
    )
    expect(tasks).toEqual([
      {
        stepId: 'analyse',
        reason: 'sources-changed',
        file: 'analyse.md',
        text: 'Step `analyse` reads `collect`, which now also has `slack-mentions`: update `analyse.md` to use it.'
      },
      {
        stepId: 'count',
        reason: 'sources-changed',
        file: 'count.sh',
        text: 'Step `count` reads `collect`, which now also has `slack-mentions`: update `count.sh` to use it.'
      }
    ])
  })

  it('asks every reader to drop a source that was removed', () => {
    expect(texts(routine([collect('ci', 'slack')]), routine([collect('ci')]))).toEqual([
      'Step `analyse` reads `collect`, which no longer has `slack`: remove what uses it from `analyse.md`.',
      'Step `count` reads `collect`, which no longer has `slack`: remove what uses it from `count.sh`.'
    ])
  })

  it('names both when sources were added and removed', () => {
    expect(texts(routine([collect('ci')]), routine([collect('github', 'slack')]))[0]).toBe(
      'Step `analyse` reads `collect`, which now also has `github` and `slack` and no longer has `ci`: update `analyse.md` to use the new sources and remove what uses the old ones.'
    )
  })

  it('makes no task for a new source step, but tells its readers', () => {
    const after = routine([collect('ci')])
    const before: RoutineDefinition = {
      ...after,
      steps: after.steps
        .slice(1)
        .map((entry) => ('parallel' in entry ? entry : { ...entry, inputs: [] }))
    }
    expect(texts(before, routine([collect('ci')]))).toEqual([
      'Step `analyse` reads `collect`, which now also has `ci`: update `analyse.md` to use it.',
      'Step `count` reads `collect`, which now also has `ci`: update `count.sh` to use it.'
    ])
  })

  it('leaves out readers that are new, and source steps that did not change', () => {
    expect(texts(routine([collect('ci')]), routine([collect('ci')]))).toEqual([])
    expect(texts(undefined, routine([collect('ci', 'slack')]))).toEqual([
      'Step `analyse` is new: write the prompt `analyse.md` from its Ask text.',
      'Step `count` is new: write the script `count.sh` from its Ask text.'
    ])
  })
})
