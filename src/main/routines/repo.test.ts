import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoutinesRepo, defaultRoutinesRoot } from './repo'

let root: string
let clock: Date
let repo: RoutinesRepo

beforeAll(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com')
  vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com')
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-routines-'))
  clock = new Date('2026-11-05T08:00:00.000Z')
  repo = new RoutinesRepo({ root, now: () => clock })
  await repo.ensure()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), content)
}

const journalRoutine = `---
title: Journal
description: Daily journal
schedule:
  days: [mon, tue, wed, thu, fri]
  time: "08:00"
steps:
  - { id: collect, type: source, sources: [github] }
  - { id: write, type: agent, prompt: write.md, inputs: [collect] }
  - { id: report, type: report }
---
Fills my daily note.
`

const githubSource = `---
title: GitHub
description: My GitHub activity
period: day
tools: [Bash]
---
List my PRs.
`

describe('defaultRoutinesRoot', () => {
  it('keeps ~/routines when it already exists', () => {
    expect(defaultRoutinesRoot('/Users/me', (path) => path === '/Users/me/routines')).toBe(
      '/Users/me/routines'
    )
  })

  it("else uses Daybreak's app data folder", () => {
    expect(defaultRoutinesRoot('/Users/me', () => false)).toBe(
      '/Users/me/Library/Application Support/Daybreak/routines'
    )
  })
})

describe('ensure', () => {
  it('creates the layout, a git repo without remote, and ignores data and runs', async () => {
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('data/\nruns/\n.daybreak/\n')
    expect(git('remote').trim()).toBe('')
    expect(git('ls-files').trim().split('\n')).toEqual(['.gitignore'])
    for (const dir of ['sources', 'routines', 'data', 'runs']) {
      await expect(readFile(join(root, dir))).rejects.toThrow(/EISDIR/)
    }
  })

  it('is safe to run again and keeps an existing .gitignore', async () => {
    await writeFile(join(root, '.gitignore'), '.DS_Store\n')
    await repo.ensure()
    await repo.ensure()

    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe(
      '.DS_Store\ndata/\nruns/\n.daybreak/\n'
    )
    expect(git('log', '--format=%s').trim().split('\n')).toHaveLength(2)
  })
  it('commits only .gitignore on start, so a routine the builder has not saved stays a draft', async () => {
    await mkdir(join(root, 'routines/journal'), { recursive: true })
    await writeFile(join(root, 'routines/journal/routine.md'), 'draft')
    await writeFile(join(root, '.gitignore'), '.DS_Store\n')

    await repo.ensure()

    expect(git('status', '--porcelain').trim()).toBe('?? routines/')
    expect(await repo.savedRoutineIds()).toEqual(new Set())
    await repo.commitDefinitions('Save journal')
    expect(await repo.savedRoutineIds()).toEqual(new Set(['journal']))
  })
})

describe('definitions', () => {
  it('reads sources and pipeline routines, and the old shape for old screens', async () => {
    await put('sources/github/source.md', githubSource)
    await put('routines/journal/routine.md', journalRoutine)

    const sources = await repo.listSources()
    const routines = await repo.listPipelineRoutines()

    expect(sources.errors).toEqual([])
    expect(sources.entries).toEqual([
      {
        id: 'github',
        dir: join(root, 'sources/github'),
        prompt: 'List my PRs.',
        definition: expect.objectContaining({ title: 'GitHub', kind: 'prompt', reuse: 'never' })
      }
    ])
    expect(routines.errors).toEqual([])
    expect(routines.entries[0]).toMatchObject({
      id: 'journal',
      description: 'Fills my daily note.',
      dir: join(root, 'routines/journal'),
      definition: { title: 'Journal', retro: 'off', missedRuns: 'latest' }
    })
    expect(routines.entries[0].definition.steps).toHaveLength(3)
    expect((await repo.getRoutine('journal')).id).toBe('journal')
    await expect(repo.getRoutine('nope')).rejects.toThrow('Unknown routine: nope')

    const legacy = (await repo.listRoutines()).entries[0]
    expect(legacy.definition).toMatchObject({ title: 'Journal', sources: ['github'] })
  })

  it('keeps the icon through the old shape and through Pause', async () => {
    await put(
      'routines/journal/routine.md',
      journalRoutine.replace('title: Journal\n', 'title: Journal\nicon: notebook-pen\n')
    )
    await repo.commitDefinitions('Add journal')

    await repo.setRoutinePaused('journal', true)

    expect((await repo.listPipelineRoutines()).entries[0].definition.icon).toBe('notebook-pen')
    expect((await repo.listRoutines()).entries[0].definition.icon).toBe('notebook-pen')
  })

  it('returns broken definitions as errors next to the good ones', async () => {
    await put('routines/journal/routine.md', journalRoutine)
    await put('routines/no-steps/routine.md', '---\ntitle: Old\nsources: [github]\n---\n')
    await put('routines/bad-yaml/routine.md', '---\ntitle: [unclosed\n---\n')
    await put('routines/bad-schema/routine.md', '---\ntitle: Missing everything\nsteps: []\n---\n')
    await put('routines/no-frontmatter/routine.md', 'Just text')
    await put('routines/Bad_Name/routine.md', journalRoutine)

    const { entries, errors } = await repo.listPipelineRoutines()

    expect(entries.map((routine) => routine.id)).toEqual(['journal'])
    expect(Object.fromEntries(errors.map((e) => [e.id, e.error]))).toEqual({
      Bad_Name: expect.stringContaining('kebab-case'),
      'bad-schema': expect.stringContaining('schedule'),
      'bad-yaml': expect.any(String),
      'no-frontmatter': expect.stringContaining('frontmatter'),
      'no-steps': expect.stringContaining('has no "steps:" list')
    })
  })

  it('commits only definition files, and nothing when nothing changed', async () => {
    await put('sources/github/source.md', githubSource)
    await put('routines/journal/routine.md', journalRoutine)
    await repo.writeData('2026-11-04', 'github', 'data')
    await put('runs/2026-11-05/journal/0800-abcd/run.json', '{}')
    await put('notes.txt', 'stray file')

    expect(await repo.commitDefinitions('Add journal')).toBe(true)
    expect(git('ls-files').trim().split('\n')).toEqual([
      '.gitignore',
      'routines/journal/routine.md',
      'sources/github/source.md'
    ])
    expect(await repo.commitDefinitions('Again')).toBe(false)

    await rm(join(root, 'sources'), { recursive: true })
    expect(await repo.commitDefinitions('Remove github')).toBe(true)
    expect(git('ls-files').trim().split('\n')).toEqual([
      '.gitignore',
      'routines/journal/routine.md'
    ])
  })

  it('lists sources and routines that differ from the last commit', async () => {
    await put('routines/journal/routine.md', journalRoutine)
    await put('sources/old/source.md', githubSource)
    await repo.commitDefinitions('Add journal')
    expect(await repo.changedDefinitions()).toEqual([])

    await put('routines/journal/plan.md', 'Plan')
    await put('sources/github/source.md', githubSource)
    await rm(join(root, 'sources/old'), { recursive: true })
    await repo.writeData('2026-11-04', 'github', 'data')

    expect(await repo.changedDefinitions()).toEqual(
      expect.arrayContaining([
        { kind: 'routine', id: 'journal', state: 'changed' },
        { kind: 'source', id: 'github', state: 'new' },
        { kind: 'source', id: 'old', state: 'deleted' }
      ])
    )
    expect(await repo.changedDefinitions()).toHaveLength(3)
  })
})

describe('source data', () => {
  it('writes and finds data for a period', async () => {
    expect(await repo.hasData('2026-11-04', 'github')).toBe(false)

    await repo.writeData('2026-11-04', 'github', '# Activity')

    expect(repo.dataPath('2026-11-04', 'github')).toBe(join(root, 'data/2026-11-04/github.md'))
    expect(await repo.hasData('2026-11-04', 'github')).toBe(true)
    expect(await repo.readData('2026-11-04', 'github')).toBe('# Activity')
  })

  it('rejects paths that leave the folder', () => {
    expect(() => repo.dataPath('../x', 'github')).toThrow()
    expect(() => repo.dataPath('2026-11-04', '../github')).toThrow()
  })

  it('deletes data older than 90 days', async () => {
    for (const period of ['2026-08-06', '2026-08-07', '2026-W31', '2026-W32', '2026-11-04']) {
      await repo.writeData(period, 'github', 'x')
    }

    const removed = await repo.cleanupData()

    // 2026-11-05 minus 90 days is 2026-08-07; W31 ends on 2026-08-03, W32 on 2026-08-10.
    expect(removed.sort()).toEqual(['2026-08-06', '2026-W31'])
    expect(await repo.hasData('2026-08-07', 'github')).toBe(true)
    expect(await repo.hasData('2026-W32', 'github')).toBe(true)
  })
})

describe('pause and resume', () => {
  const routineFile = `---
title: Journal   # my daily note
description: Daily journal
schedule:
  days: [mon, tue, wed, thu, fri]
  time: "08:00"
steps:
  - { id: report, type: report }
---

Fills my daily note.
paused: this body line is not frontmatter
`

  it('adds paused to the frontmatter, keeps every other byte, and commits that file only', async () => {
    await put('routines/journal/routine.md', routineFile)
    await put('routines/journal/write.md', 'Write it.')
    await repo.commitDefinitions('Add journal')
    await put('routines/journal/write.md', 'An unsaved builder edit.')

    await repo.setRoutinePaused('journal', true)

    const text = await readFile(join(root, 'routines/journal/routine.md'), 'utf8')
    expect(text).toBe(routineFile.replace('---\n\nFills', 'paused: true\n---\n\nFills'))
    expect((await repo.listPipelineRoutines()).entries[0].definition.paused).toBe(true)
    expect(git('log', '-1', '--format=%s').trim()).toBe('Pause journal')
    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe(
      'routines/journal/routine.md'
    )
    expect(git('status', '--porcelain').trim()).toBe('M routines/journal/write.md')
  })

  it('flips an existing paused line on resume, and commits nothing when it is already set', async () => {
    const paused = routineFile.replace('---\n\nFills', 'paused: true\n---\n\nFills')
    await put('routines/journal/routine.md', paused)
    await repo.commitDefinitions('Add journal')

    await repo.setRoutinePaused('journal', false)

    const text = await readFile(join(root, 'routines/journal/routine.md'), 'utf8')
    expect(text).toBe(paused.replace('paused: true', 'paused: false'))
    expect(git('log', '-1', '--format=%s').trim()).toBe('Resume journal')

    await repo.setRoutinePaused('journal', false)
    expect(git('log', '--format=%s').trim().split('\n')).toEqual([
      'Resume journal',
      'Add journal',
      'Set up routines folder'
    ])
  })

  it('rejects unknown routines', async () => {
    await expect(repo.setRoutinePaused('nope', true)).rejects.toThrow(/Unknown routine/)
    await expect(repo.setRoutinePaused('../x', true)).rejects.toThrow(/Invalid id/)
  })
})

describe('latest data and routine files', () => {
  it('finds the newest data file of a source', async () => {
    expect(await repo.latestData('github')).toBeUndefined()
    await repo.writeData('2026-11-03', 'github', 'old')
    await repo.writeData('2026-W45', 'github', 'week')
    await repo.writeData('2026-11-04', 'slack', 'other source')

    expect(await repo.latestData('github')).toEqual({
      sourceId: 'github',
      period: '2026-W45',
      path: join(root, 'data/2026-W45/github.md'),
      content: 'week'
    })
  })

  it('writes a file inside the routine folder, keeps its mode, and commits only that file', async () => {
    await put('routines/journal/routine.md', journalRoutine)
    await put('routines/journal/steps/check.sh', '#!/bin/sh\necho old\n')
    await chmod(join(root, 'routines/journal/steps/check.sh'), 0o755)
    await repo.commitDefinitions('Add journal')
    await put('routines/journal/write.md', 'Unsaved.')

    const path = await repo.writeRoutineFile('journal', 'steps/check.sh', '#!/bin/sh\necho new\n')
    expect(path).toBe('routines/journal/steps/check.sh')
    expect((await stat(join(root, path))).mode & 0o777).toBe(0o755)
    expect(await repo.commitFiles([path], 'Retro: improve journal')).toBe(true)

    expect(git('show', '--name-only', '--format=%s', 'HEAD').trim().split('\n')).toEqual([
      'Retro: improve journal',
      '',
      'routines/journal/steps/check.sh'
    ])
    expect(await repo.routineCommit('journal')).toBe(git('rev-parse', 'HEAD').trim())
    await expect(repo.writeRoutineFile('journal', '../other/x.md', 'x')).rejects.toThrow(
      'not inside the routine folder'
    )
  })
})
