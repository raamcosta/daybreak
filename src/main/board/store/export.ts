import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dayRange } from '@shared/board'
import { summarize } from '../summary'
import type { BoardStore } from './store'

export const DAYS_FOLDER = 'days'

/** `<dataDir>/days/<YYYY-MM-DD>.json`. */
export function dayExportPath(dataDir: string, day: string): string {
  return join(dataDir, DAYS_FOLDER, `${day}.json`)
}

/** What `days/<day>.json` holds. Read from the store at once, so the store may close right after. */
export function dayExport(store: BoardStore, day: string, now: number): Record<string, unknown> {
  const { start, end } = dayRange(day)
  const spans = store.spansForDay(day)
  const cards = store.cardsForDay(day)
  return {
    date: day,
    exportedAt: now,
    cards,
    trail: store.trailFor(cards.map((card) => card.id)),
    spans,
    ...summarize(spans, start, end, now),
    timeByLabel: store.labelTime(start, end, now)
  }
}

/**
 * Writes one day's spans and cards to `days/<day>.json`, so routines (like
 * the daily journal) can read the day without knowing the database. Written
 * to a temp file first, so a reader never sees half a file.
 */
export async function exportDay(store: BoardStore, day: string, now: number): Promise<string> {
  return writeDayFile(store.dataDir, day, dayExport(store, day, now))
}

/** Writes content made by `dayExport` to `days/<day>.json`. */
export async function writeDayFile(
  dataDir: string,
  day: string,
  content: Record<string, unknown>
): Promise<string> {
  const path = dayExportPath(dataDir, day)
  await mkdir(join(dataDir, DAYS_FOLDER), { recursive: true })
  // Its own temp name, so two writes of the same day at once can't mix.
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify(content, null, 2)}\n`)
  await rename(temp, path)
  return path
}
