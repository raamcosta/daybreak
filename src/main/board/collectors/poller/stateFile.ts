import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'

/** Where a poller keeps what it has already emitted: `<dataDir>/pollers/<id>.json`. */
export function stateFilePath(dataDir: string, id: string): string {
  return join(dataDir, 'pollers', `${id}.json`)
}

/**
 * A small JSON file, so a restart doesn't emit the same things again. A
 * missing or broken file reads as the schema's empty value.
 */
export class StateFile<S extends z.ZodTypeAny> {
  constructor(
    private readonly path: string,
    private readonly schema: S
  ) {}

  async read(): Promise<z.infer<S>> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch {
      return this.schema.parse({})
    }
    try {
      const parsed = this.schema.safeParse(JSON.parse(text))
      if (parsed.success) return parsed.data
    } catch {
      // A broken file is the same as none.
    }
    return this.schema.parse({})
  }

  /** Writes a temp file and renames it, so a crash never leaves half a file. */
  async write(state: z.infer<S>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify(state, null, 2))
    await rename(temp, this.path)
  }
}
