import { watch as fsWatch } from 'node:fs'
import { join } from 'node:path'

export interface WatchHandle {
  close(): void
}

export type Watch = (
  folder: string,
  onChange: () => void,
  onError: (error: unknown) => void
) => WatchHandle

export interface DefinitionsWatcherOptions {
  root: string
  /** Called once a burst of changes has settled. */
  onChange: () => void
  /** A save writes several files, and atomic writes add temp files, so changes are grouped. */
  debounceMs: number
  /** Unset: `fs.watch` with `recursive`, which macOS supports. */
  watch?: Watch
  log?: (message: string, error?: unknown) => void
}

const recursiveWatch: Watch = (folder, onChange, onError) => {
  const watcher = fsWatch(folder, { recursive: true }, () => onChange())
  watcher.on('error', onError)
  return watcher
}

/**
 * Tells the screens when a file under `sources/` or `routines/` changed: from
 * a form, the builder chat, or a hand edit in another app. `poke()` sends the
 * same signal for changes no file shows, like a commit.
 */
export class DefinitionsWatcher {
  private handles: WatchHandle[] = []
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: DefinitionsWatcherOptions) {}

  start(): void {
    if (this.handles.length > 0) return
    const watch = this.options.watch ?? recursiveWatch
    const log = this.options.log ?? ((message, error) => console.error(message, error ?? ''))
    for (const name of ['sources', 'routines']) {
      const folder = join(this.options.root, name)
      try {
        this.handles.push(
          watch(
            folder,
            () => this.poke(),
            (error) => log(`Stopped watching ${folder}`, error)
          )
        )
      } catch (error) {
        log(`Could not watch ${folder}`, error)
      }
    }
  }

  poke(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.options.onChange()
    }, this.options.debounceMs)
  }

  stop(): void {
    for (const handle of this.handles) handle.close()
    this.handles = []
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }
}
