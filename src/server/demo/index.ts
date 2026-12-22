import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BoardHost } from '../../main/board'
import { demoBoardHost } from '../../main/board/demo'
import type { ClaudeEnvironment } from '../../main/pipeline'
import {
  CI_REPORT,
  REMINDERS,
  STANDUP,
  ciChanges,
  outputs,
  retroThings,
  routines,
  sourceMarker,
  sources,
  standupChanges,
  standupThings,
  stepMarker,
  summaries
} from './content'
import { agentFixture, builderFixture, json, sourceFixture, summaryFixture } from './fixtures'
import { seedDemo } from './seed'

export { seedDemo } from './seed'

export interface Demo {
  /** The temp routines folder. */
  root: string
  claude: () => Promise<ClaudeEnvironment>
  /** An empty skills folder, so the catalog doesn't list mine. */
  skillsRoot: string
  /** A seeded Board in the temp folder, with a clock that reads 15:40 today. */
  board: BoardHost
  cleanup(): Promise<void>
}

interface Route {
  match: string
  fixtures: string[]
}

/** The builder's first message names the routine; later lines name the files to write. */
const BUILT_ROUTINE = 'I (?:saved|changed) the routine `([a-z0-9][a-z0-9-]*)`'
const PROMPT_TASKS = [
  'write the prompt `([^`]+)`',
  'update `([^`]+\\.md)` to match it',
  'names `([^`]+\\.md)`, which is missing'
]
const SCRIPT_TASKS = [
  'write the script `([^`]+)`',
  'update `([^`]+(?<!\\.md))` to match it',
  'names `([^`]+(?<!\\.md))`, which is missing'
]

/**
 * A fresh temp routines folder with example data, and the fake `claude` with
 * answers for every run the demo can start. The real CLI is never used.
 */
export async function setupDemo(appPath: string, now: Date): Promise<Demo> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-demo-')))
  const root = join(base, 'routines')
  const fake = join(base, 'fake-claude')
  const skillsRoot = join(base, 'skills')
  await Promise.all([mkdir(fake), mkdir(skillsRoot)])
  await seedDemo(root, now)

  const fixture = async (name: string, content: string): Promise<string> => {
    const path = join(fake, `${name}.ndjson`)
    await writeFile(path, content)
    return path
  }
  const route = async (match: string, name: string, content: string): Promise<Route> => ({
    match,
    fixtures: [await fixture(name, content)]
  })
  const step = (routineId: string, stepId: string, files: Record<string, string>): Promise<Route> =>
    route(
      stepMarker(routineId, stepId),
      `${routineId}-${stepId}`,
      agentFixture({ ...files, 'output.md': outputs[`${routineId}/${stepId}`] }, 'Done.')
    )

  const builderWrite = builderFixture(
    [
      { capture: { name: 'ROUTINE', pattern: BUILT_ROUTINE } },
      { tool: 'Read', input: { file_path: 'CATALOG.md' }, output: '# Catalog' },
      { sleep: 600 },
      ...PROMPT_TASKS.map((pattern) => ({
        writeEach: {
          pattern,
          path: 'routines/__ROUTINE__/$1',
          content: 'A prompt written by the demo builder. Say what this step should find.\n'
        }
      })),
      ...SCRIPT_TASKS.map((pattern) => ({
        writeEach: {
          pattern,
          path: 'routines/__ROUTINE__/$1',
          content: '#!/bin/sh\necho "A script written by the demo builder."\n',
          mode: '755'
        }
      }))
    ],
    'I wrote the files the form asked for. This is the demo, so they are placeholders. Press Save to commit them.'
  )

  const routes: Route[] = [
    ...(await Promise.all(
      Object.keys(sources).map((id) =>
        route(sourceMarker(id), `source-${id}`, sourceFixture(sources[id].data))
      )
    )),
    await step(STANDUP, 'draft', { 'things.json': json({ things: standupThings() }) }),
    await step(STANDUP, 'post', { 'changes.json': json({ changes: standupChanges }) }),
    await step(CI_REPORT, 'summarize', {}),
    await step(CI_REPORT, 'file-ticket', { 'changes.json': json({ changes: ciChanges }) }),
    await step(REMINDERS, 'triage', {}),
    await route(
      'You run the retro of my routine',
      'retro',
      agentFixture(
        { 'things.json': json({ things: retroThings() }), 'output.md': outputs.retro },
        'Done.'
      )
    ),
    ...(await Promise.all(
      Object.entries(routines).map(([id, { definition }]) =>
        route(
          `at the end of a run of my routine "${definition.title}"`,
          `summary-${id}`,
          summaryFixture(summaries[id])
        )
      )
    )),
    await route('I saved the routine `', 'builder-write', builderWrite),
    await route('[Daybreak: I changed the routine `', 'builder-changed', builderWrite),
    await route(
      '[Daybreak:',
      'builder-note',
      builderFixture([{ sleep: 400 }], 'Noted. Press Save when you are happy with it.')
    ),
    // Anything else: a routine made in the demo, or my answer in a builder chat.
    await route(
      '',
      'fallback',
      agentFixture(
        {
          'things.json': json({ things: [] }),
          'changes.json': json({ changes: [] }),
          'output.md': 'The demo has no answer for this step.\n'
        },
        'This is the demo, so there is no real Claude here. This answer is made up.'
      )
    )
  ]
  const routesPath = join(fake, 'routes.json')
  await writeFile(routesPath, JSON.stringify({ routes, log: join(fake, 'calls.ndjson') }))

  const environment: ClaudeEnvironment = {
    binary: join(appPath, 'test', 'fake-claude', 'claude'),
    env: { ...process.env, FAKE_CLAUDE_ROUTES: routesPath }
  }
  return {
    root,
    claude: async () => environment,
    skillsRoot,
    board: demoBoardHost(join(base, 'board'), now),
    // maxRetries: the Board may still be writing its day file as the server closes.
    cleanup: () => rm(base, { recursive: true, force: true, maxRetries: 5 })
  }
}
