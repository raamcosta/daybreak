import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { RoutineDefinition, SourceDefinition } from '@shared/pipeline'
import {
  readRoutines,
  readSources,
  routineMarkdown,
  sourceBody,
  sourceMarkdown,
  writeRoutine,
  writeSource
} from './definitions'

let root: string | undefined

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

it('reads tools that the builder chat wrote as a one-line list', async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-definitions-'))
  await mkdir(join(root, 'sources', 'slack-yesterday'), { recursive: true })
  await writeFile(
    join(root, 'sources', 'slack-yesterday', 'source.md'),
    [
      '---',
      'title: Slack Yesterday',
      'description: My Slack activity of the day before.',
      'period: day',
      'kind: prompt',
      'tools: [mcp__plugin_slack_slack__slack_search_public_and_private, mcp__plugin_slack_slack__slack_read_thread]',
      '---',
      'Collect my Slack activity.',
      ''
    ].join('\n')
  )

  const { entries, errors } = await readSources(root)

  expect(errors).toEqual([])
  expect(entries[0].definition.tools).toEqual([
    'mcp__plugin_slack_slack__slack_search_public_and_private',
    'mcp__plugin_slack_slack__slack_read_thread'
  ])
})

it('writes a monthly schedule to routine.md and reads it back the same', async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-definitions-'))
  const definition = RoutineDefinition.parse({
    title: 'Invoices',
    description: 'Sends my invoices.',
    schedule: { monthDays: [1, 15], time: '08:00' },
    steps: [{ id: 'report', type: 'report' }]
  })

  const path = await writeRoutine(root, 'invoices', definition)

  expect(await readFile(path, 'utf8')).toContain(
    "schedule:\n  monthDays: [1, 15]\n  time: '08:00'\n"
  )
  const { entries, errors } = await readRoutines(root)
  expect(errors).toEqual([])
  expect(entries[0].definition).toEqual(definition)
})

it('writes the icon back, and leaves a file without one as it was', async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-definitions-'))
  const plain = RoutineDefinition.parse({
    title: 'Journal',
    description: 'My journal.',
    schedule: { days: ['mon'], time: '08:00' },
    steps: [{ id: 'report', type: 'report' }]
  })
  await writeRoutine(root, 'journal', plain)
  const text = await readFile(join(root, 'routines', 'journal', 'routine.md'), 'utf8')
  expect(text).not.toContain('icon')

  await writeRoutine(root, 'journal', { ...plain, icon: 'notebook-pen' })
  await writeRoutine(root, 'odd', { ...plain, icon: 'unicorn' })
  const { entries, errors } = await readRoutines(root)
  expect(errors).toEqual([])
  expect(entries.map((e) => [e.id, e.definition.icon])).toEqual([
    ['journal', 'notebook-pen'],
    ['odd', 'unicorn']
  ])
  expect(routineMarkdown(entries[0].definition)).toMatch(
    /^description: My journal\.\nicon: notebook-pen$/m
  )
})

it('writes a source icon back with the prompt', async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-definitions-'))
  const definition = SourceDefinition.parse({
    title: 'GitHub',
    description: 'My PRs.',
    period: 'day',
    tools: []
  })
  expect(sourceMarkdown(definition, 'Collect.')).not.toContain('icon')
  await writeSource(root, 'github', { ...definition, icon: 'git-pull-request' }, 'Collect.')

  const { entries } = await readSources(root)
  expect(entries[0].definition.icon).toBe('git-pull-request')
  expect(await sourceBody(root, 'github')).toBe('Collect.')
})
