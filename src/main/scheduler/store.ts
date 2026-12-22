import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'

const SchedulerState = z.object({
  /** Newest day each routine got its scheduled run for, e.g. `{ journal: "2026-11-05" }`. */
  lastCompleted: z.record(z.string(), z.string()).default({})
})
export type SchedulerState = z.infer<typeof SchedulerState>

/** Where the scheduler keeps its state inside the routines folder (git-ignored). */
export function schedulerStatePath(routinesRoot: string): string {
  return join(routinesRoot, '.daybreak', 'scheduler.json')
}

/** The scheduler's bookkeeping, kept in memory and saved to a small JSON file. */
export class SchedulerStore {
  private state: SchedulerState = SchedulerState.parse({})
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly path: string) {}

  /** Reads the file. A missing or broken file starts empty: routines then run only for today. */
  async load(): Promise<void> {
    try {
      this.state = SchedulerState.parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`Could not read ${this.path}, starting fresh`, error)
      }
      this.state = SchedulerState.parse({})
    }
  }

  lastCompleted(): Record<string, string> {
    return { ...this.state.lastCompleted }
  }

  async markCompleted(routineId: string, forDate: string): Promise<void> {
    const current = this.state.lastCompleted[routineId]
    if (current !== undefined && current >= forDate) return
    this.state.lastCompleted = { ...this.state.lastCompleted, [routineId]: forDate }
    await this.save()
  }

  private save(): Promise<void> {
    const content = `${JSON.stringify(this.state, null, 2)}\n`
    this.saving = this.saving.catch(() => undefined).then(() => this.write(content))
    return this.saving
  }

  private async write(content: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.${randomUUID()}.tmp`
    await writeFile(temp, content)
    await rename(temp, this.path)
  }
}
