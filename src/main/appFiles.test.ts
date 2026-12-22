import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { APP_FILES, appFile, devFile, type AppFileName } from './appFiles'

const config = parse(readFileSync(resolve('electron-builder.yml'), 'utf8')) as {
  files: string[]
  extraResources: { from: string; to: string }[]
}
const names = Object.keys(APP_FILES) as AppFileName[]

/** Where electron-builder.yml puts a project file in Resources, or null when it is left out. */
function packedAt(repo: string): string | null {
  for (const { from, to } of config.extraResources) {
    if (repo === from) return to
    if (repo.startsWith(`${from}/`)) return to + repo.slice(from.length)
  }
  return null
}

describe('the files the built app needs', () => {
  it.each(names)('%s is packed by electron-builder.yml', (name) => {
    const { repo, packed } = APP_FILES[name]
    expect(packedAt(repo), `Add ${repo} to extraResources in electron-builder.yml`).toBe(packed)
  })

  it.each(names.filter((name) => !('built' in APP_FILES[name])))('%s exists', (name) => {
    expect(existsSync(resolve(APP_FILES[name].repo))).toBe(true)
  })

  it('packs the code, and nothing else from the project folder', () => {
    // With no plain pattern at all, electron-builder packs the whole folder, private files too.
    expect([...config.files].sort()).toEqual([
      'LICENSE.md',
      'out/main/**',
      'out/preload/**',
      'out/renderer/**'
    ])
  })
})

describe('finding a file', () => {
  const dev = { isPackaged: false, resourcesPath: '/R', appPath: '/repo' }
  const built = { ...dev, isPackaged: true }

  it('looks in the repo in dev and in Resources when packaged', () => {
    expect(appFile(dev, 'builderPrompt')).toBe('/repo/resources/builder/builder.md')
    expect(appFile(built, 'builderPrompt')).toBe('/R/builder/builder.md')
  })

  it('refuses a dev-only file in the built app', () => {
    expect(devFile(dev, 'resources/icon.png')).toBe('/repo/resources/icon.png')
    expect(() => devFile(built, 'resources/icon.png')).toThrow('not in the built app')
  })
})
