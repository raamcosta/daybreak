import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULT_SETTINGS, Settings, SettingsPatch } from '@shared/settings'

/** Where the settings live inside the routines folder (git-ignored with `.daybreak/`). */
export function settingsPath(routinesRoot: string): string {
  return join(routinesRoot, '.daybreak', 'settings.json')
}

/** The app settings, kept in memory and saved to a small JSON file. */
export class SettingsStore {
  private current: Settings = DEFAULT_SETTINGS
  private saving: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<(settings: Settings, changed: (keyof Settings)[]) => void>()

  constructor(private readonly path: string) {}

  /** Reads the file. A missing file gives the defaults; a broken one is logged and replaced on the next save. */
  async load(): Promise<Settings> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      const parsed = Settings.safeParse(raw)
      this.current = parsed.success ? parsed.data : keepValidFields(raw)
      if (!parsed.success) {
        console.error(`Some settings in ${this.path} are not valid`, parsed.error)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`Could not read ${this.path}, using the defaults`, error)
      }
      this.current = DEFAULT_SETTINGS
    }
    return this.get()
  }

  get(): Settings {
    return { ...this.current }
  }

  /** Validates, saves and tells listeners which fields changed. Rejects, saving nothing, on bad values. */
  async update(patch: unknown): Promise<Settings> {
    const parsed = SettingsPatch.strict().parse(patch)
    const next = Settings.parse({ ...this.current, ...parsed })
    const changed = (Object.keys(next) as (keyof Settings)[]).filter(
      (key) => JSON.stringify(next[key]) !== JSON.stringify(this.current[key])
    )
    this.current = next
    await this.save()
    if (changed.length > 0) {
      for (const listener of this.listeners) listener(this.get(), changed)
    }
    return this.get()
  }

  onChange(listener: (settings: Settings, changed: (keyof Settings)[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private save(): Promise<void> {
    const content = `${JSON.stringify(this.current, null, 2)}\n`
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

// One hand-edited bad value should not reset every other setting.
function keepValidFields(raw: unknown): Settings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_SETTINGS
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (SettingsPatch.safeParse({ [key]: value }).success) kept[key] = value
  }
  return Settings.parse(kept)
}
