import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  AgentStep,
  HumanStep,
  ReportStep,
  RoutineDefinition,
  ScriptStep,
  SourceDefinition,
  SourceStep
} from '@shared/pipeline'
import { Schedule } from '@shared/model'
import { ENTRY_ICONS } from '@shared/icons'
import { builderPaths, loadSystemPrompt } from './prompts'

const paths = builderPaths({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
const text = readFileSync(paths.systemPrompt, 'utf8')

function example(kind: 'source' | 'routine' | 'schedule'): unknown {
  const match = new RegExp('```yaml ' + kind + '\\n([\\s\\S]*?)```').exec(text)
  if (!match) throw new Error(`no ${kind} example in builder.md`)
  return parse(match[1])
}

describe('builder system prompt', () => {
  it('has examples that match the pipeline schemas', () => {
    expect(SourceDefinition.safeParse(example('source')).error).toBeUndefined()
    expect(RoutineDefinition.safeParse(example('routine')).error).toBeUndefined()
    expect(JSON.stringify(example('routine'))).toContain('Post the approved standup in #team-app.')
  })

  it('describes the weekly and the monthly schedule, with an example that parses', () => {
    const { schedule } = example('schedule') as { schedule: unknown }
    expect(Schedule.parse(schedule)).toEqual({ monthDays: [5, 20], time: '09:00' })
    expect(text).toContain('`monthDays`')
    expect(text).toContain('runs on its last day instead')
  })

  it('fills in the routines folder', async () => {
    const prompt = await loadSystemPrompt(paths, '/Users/me/routines')
    expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/)
    expect(prompt).toContain('`/Users/me/routines/sources/`')
  })

  it('tells the chat to pick an icon from the list as its last step, and to keep one I chose', async () => {
    const prompt = await loadSystemPrompt(paths, '/Users/me/routines')
    expect(prompt).toContain('**Pick the icon, as your last step.**')
    expect(prompt).toContain('If `icon` is already set, keep it')
    expect(prompt).toContain('not a generic one')
    for (const name of ENTRY_ICONS) expect(prompt).toContain(`\`${name}\``)
    expect(text).toContain('{{ICONS}}')
    const examples = [example('source'), example('routine')] as { icon: string }[]
    for (const { icon } of examples) expect(ENTRY_ICONS).toContain(icon)
  })

  it('names every key of routine.md, its steps and source.md', () => {
    const schemas = [RoutineDefinition, SourceDefinition, SourceStep, AgentStep, ScriptStep]
    for (const schema of [...schemas, HumanStep, ReportStep]) {
      for (const key of Object.keys(schema.shape)) expect(text).toContain(`\`${key}\``)
    }
  })

  it('has no words from the old routine format', () => {
    for (const old of ['plan.md', 'execute.md', 'writeTools', 'expires', 'learnings', 'proposal']) {
      expect(text).not.toContain(old)
    }
  })
})
