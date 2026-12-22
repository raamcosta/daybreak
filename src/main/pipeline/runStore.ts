import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { RoutineDefinition, RunFile, RunRef } from '@shared/pipeline'
import { readJsonOrThrow, readText, writeJsonFile } from './files'
import { dayKey } from './periods'

const RUN_FILE = 'run.json'
/** The routine as it was when the run started, so a retry runs the same steps. */
const SNAPSHOT_FILE = 'routine.json'
/** Failures and retries, one JSON object per line, for the retro. */
const HISTORY_FILE = 'history.ndjson'
const STEP_ID = /^[a-z0-9][a-z0-9-]*$/

export const RunSnapshot = z.object({
  definition: RoutineDefinition,
  /** The body of routine.md. */
  description: z.string()
})
export type RunSnapshot = z.infer<typeof RunSnapshot>

export const HistoryEntry = z.object({
  at: z.string(),
  stepId: z.string(),
  event: z.enum(['failed', 'retry']),
  error: z.string().optional()
})
export type HistoryEntry = z.infer<typeof HistoryEntry>

/** The files of runs under `runs/<date>/<routineId>/<runId>/`. */
export class RunStore {
  readonly runsRoot: string

  constructor(root: string) {
    this.runsRoot = join(root, 'runs')
  }

  /** A new ref for a run that starts now: `HHMM-xxxx`, unique in its day. */
  newRef(routineId: string, now: Date): RunRef {
    const time = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    const suffix = [...randomBytes(4)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('')
    return RunRef.parse({ date: dayKey(now), routineId, runId: `${time}-${suffix}` })
  }

  runDir(ref: RunRef): string {
    const { date, routineId, runId } = RunRef.parse(ref)
    return join(this.runsRoot, date, routineId, runId)
  }

  stepDir(ref: RunRef, stepId: string): string {
    if (!STEP_ID.test(stepId)) throw new Error(`Invalid step id: ${stepId}`)
    return join(this.runDir(ref), stepId)
  }

  async create(ref: RunRef, file: RunFile, snapshot: RunSnapshot): Promise<void> {
    const dir = this.runDir(ref)
    await mkdir(dir, { recursive: true })
    await writeJsonFile(join(dir, SNAPSHOT_FILE), snapshot)
    await this.write(ref, file)
  }

  async read(ref: RunRef): Promise<RunFile | undefined> {
    return readJsonOrThrow(join(this.runDir(ref), RUN_FILE), RunFile)
  }

  async write(ref: RunRef, file: RunFile): Promise<void> {
    await writeJsonFile(join(this.runDir(ref), RUN_FILE), RunFile.parse(file))
  }

  async readSnapshot(ref: RunRef): Promise<RunSnapshot> {
    const snapshot = await readJsonOrThrow(join(this.runDir(ref), SNAPSHOT_FILE), RunSnapshot)
    if (!snapshot) throw new Error(`The run ${refText(ref)} has no ${SNAPSHOT_FILE}`)
    return snapshot
  }

  async appendHistory(ref: RunRef, entry: HistoryEntry): Promise<void> {
    await appendFile(join(this.runDir(ref), HISTORY_FILE), `${JSON.stringify(entry)}\n`)
  }

  historyPath(ref: RunRef): string {
    return join(this.runDir(ref), HISTORY_FILE)
  }

  async readHistory(ref: RunRef): Promise<HistoryEntry[]> {
    const text = (await readText(this.historyPath(ref))) ?? ''
    return text
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [HistoryEntry.parse(JSON.parse(line))]
        } catch {
          return []
        }
      })
  }

  /** Every run folder with a run.json, newest first. Optionally only one routine's. */
  async list(routineId?: string): Promise<RunRef[]> {
    const days = await mapSome(await folders(this.runsRoot), async (date) => {
      const refs: RunRef[] = []
      const routines = routineId ? [routineId] : await folders(join(this.runsRoot, date))
      for (const r of routines) {
        for (const runId of await folders(join(this.runsRoot, date, r))) {
          const parsed = RunRef.safeParse({ date, routineId: r, runId })
          if (parsed.success) refs.push(parsed.data)
        }
      }
      return refs
    })
    return days
      .flat()
      .sort((a, b) => b.date.localeCompare(a.date) || b.runId.localeCompare(a.runId))
  }
}

/** How many runs are read at once: enough to be quick, few enough to never run out of open files. */
export const READ_AT_ONCE = 16

/** Like `Promise.all` over a map, a few at a time. The results keep the order of `items`. */
export async function mapSome<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let from = 0; from < items.length; from += READ_AT_ONCE) {
    results.push(...(await Promise.all(items.slice(from, from + READ_AT_ONCE).map(work))))
  }
  return results
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export function refText(ref: RunRef): string {
  return `${ref.date}/${ref.routineId}/${ref.runId}`
}

async function folders(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}
