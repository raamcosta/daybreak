import { describe, expect, it } from 'vitest'
import { RoutineDefinition } from './pipeline'

const nightlyCi = {
  title: 'Nightly CI',
  description: 'A report on the nightly jobs.',
  schedule: { days: ['mon', 'tue'], time: '09:30' },
  steps: [
    { id: 'collect', type: 'source', sources: ['ci-nightly'] },
    { id: 'analyse', type: 'agent', inputs: ['collect'], prompt: 'analyse.md' },
    { id: 'report', type: 'report', inputs: ['analyse'], show: ['analyse'] }
  ]
}

function problems(steps: unknown[]): string[] {
  const parsed = RoutineDefinition.safeParse({ ...nightlyCi, steps })
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe('RoutineDefinition', () => {
  it('reads a pipeline and fills in the defaults', () => {
    const routine = RoutineDefinition.parse(nightlyCi)
    expect(routine.retro).toBe('off')
    expect(routine.steps[1]).toMatchObject({ write: false, mode: 'headless', tools: [] })
  })

  it('reads a parallel group of sources', () => {
    expect(
      problems([
        {
          parallel: [
            { id: 'ci', type: 'source', sources: ['ci-nightly'] },
            { id: 'jira', type: 'source', sources: ['my-tickets'] }
          ]
        },
        { id: 'sum', type: 'agent', inputs: ['ci', 'jira'], prompt: 'sum.md' },
        { id: 'gate', type: 'human', kind: 'approve', inputs: ['sum'] },
        { id: 'send', type: 'agent', inputs: ['gate'], prompt: 'send.md', write: true },
        { id: 'report', type: 'report' }
      ])
    ).toEqual([])
  })

  it('needs a report step at the end, and only there', () => {
    expect(problems([{ id: 'collect', type: 'source', sources: ['x'] }])).toContain(
      'The last step must be a report step.'
    )
    expect(
      problems([
        { id: 'early', type: 'report' },
        { id: 'report', type: 'report' }
      ])
    ).toContain('The report step must be the last step.')
  })

  it('only reads earlier steps, not steps of the same group', () => {
    expect(
      problems([
        {
          parallel: [
            { id: 'a', type: 'source', sources: ['x'] },
            { id: 'b', type: 'agent', inputs: ['a'], prompt: 'b.md' }
          ]
        },
        { id: 'report', type: 'report', show: ['later'] }
      ])
    ).toEqual([
      'Step "b" reads "a", which is not an earlier step.',
      'The report shows "later", which is not an earlier step.'
    ])
  })

  it('refuses double ids and the ids kept for the retro', () => {
    expect(
      problems([
        { id: 'retro', type: 'source', sources: ['x'] },
        { id: 'retro', type: 'source', sources: ['x'] },
        { id: 'report', type: 'report' }
      ])
    ).toEqual(
      expect.arrayContaining([
        'Step id "retro" is kept for the app.',
        'Two steps have the id "retro".'
      ])
    )
  })

  it('keeps human and report steps out of parallel groups', () => {
    expect(
      problems([
        {
          parallel: [
            { id: 'a', type: 'source', sources: ['x'] },
            { id: 'gate', type: 'human', kind: 'approve' }
          ]
        },
        { id: 'report', type: 'report' }
      ])
    ).not.toEqual([])
  })

  it('allows the browser only for interactive steps', () => {
    expect(
      problems([
        { id: 'edit', type: 'agent', prompt: 'edit.md', write: true, browser: 'chrome' },
        { id: 'report', type: 'report' }
      ])
    ).toEqual(['Step "edit" can use the browser only when it is interactive.'])
  })

  it('refuses prompt and script paths outside the routine folder', () => {
    expect(
      problems([
        { id: 'a', type: 'agent', prompt: '../other/plan.md' },
        { id: 'b', type: 'script', run: '/bin/rm' },
        { id: 'report', type: 'report' }
      ])
    ).toHaveLength(2)
  })
})

describe('schedule', () => {
  function scheduleProblems(schedule: unknown): string[] {
    const parsed = RoutineDefinition.safeParse({ ...nightlyCi, schedule })
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
  }

  it('reads the weekly form as before', () => {
    expect(RoutineDefinition.parse(nightlyCi).schedule).toEqual({
      days: ['mon', 'tue'],
      time: '09:30'
    })
    expect(scheduleProblems({ days: [], time: '09:30' })).toHaveLength(1)
    expect(scheduleProblems({ days: ['someday'], time: '09:30' })).toHaveLength(1)
  })

  it('reads the monthly form', () => {
    const routine = RoutineDefinition.parse({
      ...nightlyCi,
      schedule: { monthDays: [1, 15, 31], time: '09:00' }
    })
    expect(routine.schedule).toEqual({ monthDays: [1, 15, 31], time: '09:00' })
  })

  it('refuses monthly days that are not 1 to 31, repeated, or missing', () => {
    expect(scheduleProblems({ monthDays: [0], time: '09:00' })).toHaveLength(1)
    expect(scheduleProblems({ monthDays: [32], time: '09:00' })).toHaveLength(1)
    expect(scheduleProblems({ monthDays: [1.5], time: '09:00' })).toHaveLength(1)
    expect(scheduleProblems({ monthDays: [], time: '09:00' })).toHaveLength(1)
    expect(scheduleProblems({ monthDays: [5, 5], time: '09:00' })).toEqual([
      'Each day of the month can be listed once.'
    ])
    expect(scheduleProblems({ monthDays: [5], time: '9am' })).toEqual(['expected HH:MM'])
  })

  it('needs exactly one of days and monthDays', () => {
    expect(scheduleProblems({ days: ['mon'], monthDays: [5], time: '09:00' })).toEqual([
      'Use either days (weekly) or monthDays (monthly), not both.'
    ])
    expect(scheduleProblems({ time: '09:00' })).toEqual([
      'Needs days (weekly) or monthDays (monthly).'
    ])
  })
})
