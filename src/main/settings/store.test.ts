import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { SettingsStore, settingsPath } from './store'

let root: string
let path: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-settings-'))
  path = settingsPath(root)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('settings', () => {
  it('lives in .daybreak/settings.json and starts with the defaults', async () => {
    const store = new SettingsStore(path)

    expect(path).toBe(join(root, '.daybreak', 'settings.json'))
    expect(await store.load()).toEqual({
      maxConcurrentRuns: 2,
      sourceModel: 'sonnet',
      planModel: 'opus',
      openAtLogin: true,
      terminalApp: 'Ghostty',
      workspaceFolders: {},
      herdrWorkspace: 'routines',
      herdrBackend: 'tui',
      t3Projects: [],
      deadlineLeadMinutes: 15
    })
  })

  it('saves changes, tells listeners what changed, and loads them back', async () => {
    const store = new SettingsStore(path)
    await store.load()
    const changes: string[][] = []
    store.onChange((_, changed) => changes.push(changed))

    const saved = await store.update({
      maxConcurrentRuns: 3,
      planModel: 'sonnet',
      openAtLogin: true
    })

    expect(saved).toMatchObject({ maxConcurrentRuns: 3, planModel: 'sonnet' })
    expect(changes).toEqual([['maxConcurrentRuns', 'planModel']])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(saved)
    expect(await new SettingsStore(path).load()).toEqual(saved)
  })

  it('rejects bad values and unknown keys without saving', async () => {
    const store = new SettingsStore(path)
    await store.load()

    await expect(store.update({ maxConcurrentRuns: 0 })).rejects.toThrow()
    await expect(store.update({ sourceModel: '  ' })).rejects.toThrow()
    await expect(store.update({ colour: 'blue' })).rejects.toThrow()

    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    await expect(readFile(path, 'utf8')).rejects.toThrow()
  })

  it('keeps the valid fields of a hand-edited file', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ maxConcurrentRuns: 'many', terminalApp: 'iTerm' }))

    expect(await new SettingsStore(path).load()).toEqual({
      ...DEFAULT_SETTINGS,
      terminalApp: 'iTerm'
    })

    await writeFile(path, 'not json')
    expect(await new SettingsStore(path).load()).toEqual(DEFAULT_SETTINGS)
  })
})
