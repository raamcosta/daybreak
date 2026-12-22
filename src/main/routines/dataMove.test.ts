import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { moveDataToCoveredDays } from './dataMove'

let root: string
let trash: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-datamove-')))
  trash = join(root, 'trash')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(day: string, sourceId: string, text: string): Promise<void> {
  await mkdir(join(root, 'data', day), { recursive: true })
  await writeFile(join(root, 'data', day, `${sourceId}.md`), text)
}

const read = (day: string, sourceId: string): Promise<string> =>
  readFile(join(root, 'data', day, `${sourceId}.md`), 'utf8')

describe('moveDataToCoveredDays', () => {
  it('moves each file to the last weekday before its run day, once', async () => {
    // 2026-11-30 is a Monday: its run collected Friday 27.
    await put('2026-11-27', 'slack', 'thu 26')
    await put('2026-11-30', 'slack', 'fri 27')
    await put('2026-12-01', 'slack', 'mon 30')
    await put('2026-12-02', 'slack', 'tue 1')
    await put('2026-12-02', 'ci', 'window')
    // A weekend run collected Friday too, so the Monday file already took that day.
    await put('2026-11-29', 'github', 'fri 27 from sunday')
    await put('2026-11-30', 'github', 'fri 27 from monday')

    const nowSources = new Set(['ci'])
    const result = await moveDataToCoveredDays({ root, nowSources, trashDir: trash })

    expect(await read('2026-11-26', 'slack')).toBe('thu 26')
    expect(await read('2026-11-27', 'slack')).toBe('fri 27')
    expect(await read('2026-11-30', 'slack')).toBe('mon 30')
    expect(await read('2026-12-01', 'slack')).toBe('tue 1')
    expect(await read('2026-11-27', 'github')).toBe('fri 27 from sunday')
    expect((await readdir(join(root, 'data'))).sort()).toEqual([
      '2026-11-26',
      '2026-11-27',
      '2026-11-30',
      '2026-12-01'
    ])
    expect((await readdir(trash)).sort()).toEqual([
      'daybreak-data-2026-11-30-github.md',
      'daybreak-data-2026-12-02-ci.md'
    ])
    expect(result).toEqual({ moved: 5, trashed: 2 })

    expect(await moveDataToCoveredDays({ root, nowSources, trashDir: trash })).toEqual({
      moved: 0,
      trashed: 0
    })
    expect(await read('2026-12-01', 'slack')).toBe('tue 1')
  })

  it('only leaves its marker when there is no data yet', async () => {
    expect(await moveDataToCoveredDays({ root, nowSources: new Set(), trashDir: trash })).toEqual({
      moved: 0,
      trashed: 0
    })
    expect(await readdir(join(root, '.daybreak'))).toEqual(['data-by-covered-day'])
  })
})
