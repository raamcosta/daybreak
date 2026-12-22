import { describe, expect, it } from 'vitest'
import { agentPrompt, type AgentPromptOptions } from './prompts'

const base: AgentPromptOptions = {
  routineTitle: 'Standup',
  forDate: '2026-11-30',
  task: 'Do the task.',
  inputs: [],
  stepDir: '/runs/step',
  things: false,
  changes: false,
  interactive: false
}

describe('agentPrompt', () => {
  it('tells a read-only step how to fail', () => {
    const prompt = agentPrompt(base)

    expect(prompt).toContain('write the reason in `/runs/step/failed.md`')
    expect(prompt).not.toContain('only before you change anything')
  })

  it('tells a write step to fail only before it changes anything', () => {
    const prompt = agentPrompt({ ...base, changes: true })

    expect(prompt).toContain('write the reason in `/runs/step/failed.md`')
    expect(prompt).toContain('Do this only before you change anything')
    expect(prompt).toContain('If you already changed something, do not write `failed.md`')
  })
})
