import { mkdir, readdir, rename, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dayBefore } from '../pipeline/periods'
import { exists } from '../pipeline/files'

const DAY = /^\d{4}-\d{2}-\d{2}$/

export interface DataMoveOptions {
  /** The routines folder. */
  root: string
  /** Sources that describe what is true now. Their saved data is never reused, so it goes. */
  nowSources: Set<string>
  /** Where files that can't move go, instead of being deleted. */
  trashDir: string
}

/** Marks that the data folder is laid out by covered day. */
export function dataMoveMarker(root: string): string {
  return join(root, '.daybreak', 'data-by-covered-day')
}

/**
 * Sources used to save their data under the run's day, while it held the
 * last weekday before that day. Moves each file once to the day it covers,
 * so routines can reuse it by day. A file that would replace another, and
 * the data of "now" sources, go to the Trash.
 */
export async function moveDataToCoveredDays(
  options: DataMoveOptions
): Promise<{ moved: number; trashed: number }> {
  const marker = dataMoveMarker(options.root)
  const result = { moved: 0, trashed: 0 }
  if (await exists(marker)) return result
  const dataDir = join(options.root, 'data')
  const folders = (await exists(dataDir))
    ? (await readdir(dataDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && DAY.test(entry.name))
        .map((entry) => entry.name)
        .sort()
    : []
  // Oldest first: each folder moves to an earlier day, which has already moved out.
  for (const folder of folders) {
    const target = dayBefore(folder, true)
    for (const name of await readdir(join(dataDir, folder))) {
      if (!name.endsWith('.md')) continue
      const from = join(dataDir, folder, name)
      const to = join(dataDir, target, name)
      if (options.nowSources.has(name.slice(0, -3)) || (await exists(to))) {
        await toTrash(from, `daybreak-data-${folder}-${name}`, options.trashDir)
        result.trashed += 1
        continue
      }
      await mkdir(join(dataDir, target), { recursive: true })
      await rename(from, to)
      result.moved += 1
    }
    await rmdir(join(dataDir, folder)).catch(() => undefined)
  }
  await mkdir(join(options.root, '.daybreak'), { recursive: true })
  await writeFile(marker, `${new Date().toISOString()}\n`)
  return result
}

async function toTrash(path: string, name: string, trashDir: string): Promise<void> {
  await mkdir(trashDir, { recursive: true })
  let target = join(trashDir, name)
  for (let n = 2; await exists(target); n++) target = join(trashDir, `${n}-${name}`)
  await rename(path, target)
}
