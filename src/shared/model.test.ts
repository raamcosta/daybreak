import { describe, expect, it } from 'vitest'
import { PlanOutput, RoutineDefinition } from './model'

describe('model', () => {
  it('fills routine defaults', () => {
    const routine = RoutineDefinition.parse({
      title: 'Journal',
      description: 'Daily journal',
      schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '08:00' },
      sources: ['git', 'github'],
      output: 'proposal'
    })

    expect(routine).toMatchObject({
      period: 'day',
      missedRuns: 'latest',
      expires: 'end-of-day',
      retro: 'daily',
      batchApprove: false
    })
    expect(routine.model).toBeUndefined()
    expect(routine.herdrWorkspace).toBeUndefined()
    expect(routine.execute).toEqual({ mode: 'headless', permissions: 'ask' })
  })

  it('fills the execute defaults inside a partial execute block', () => {
    const routine = RoutineDefinition.parse({
      title: 'Journal',
      description: 'Daily journal',
      schedule: { days: ['mon'], time: '08:00' },
      sources: [],
      output: 'proposal',
      execute: { mode: 'interactive', browser: 'chrome' }
    })

    expect(routine.execute).toEqual({ mode: 'interactive', browser: 'chrome', permissions: 'ask' })
    expect(RoutineDefinition.safeParse({ ...routine, execute: { mode: 'later' } }).success).toBe(
      false
    )
  })

  it('parses a plan output with blocks and actions', () => {
    const output = PlanOutput.parse({
      items: [
        {
          id: 'journal-2026-11-05',
          kind: 'proposal',
          title: 'Fill yesterday’s journal',
          summary: 'Adds 4 lines to "What I did"',
          blocks: [{ id: 'what-i-did', type: 'markdown', text: '- Reviewed PRs', original: '' }],
          actions: [
            {
              id: 'write-note',
              title: 'Update note',
              target: 'Notes: Dailies/November/04-11-26.md',
              tool: 'Edit',
              contentFrom: ['what-i-did']
            }
          ]
        }
      ]
    })

    expect(output.items[0].actions[0].enabled).toBe(true)
  })

  it('rejects an unknown block type', () => {
    const result = PlanOutput.safeParse({
      items: [
        { id: 'x', kind: 'report', title: 't', summary: 's', blocks: [{ id: 'b', type: 'video' }] }
      ]
    })

    expect(result.success).toBe(false)
  })
})
