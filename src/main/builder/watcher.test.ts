import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DefinitionsWatcher, type Watch } from './watcher'

let watcher: DefinitionsWatcher | undefined
let root: string | undefined

afterEach(async () => {
  watcher?.stop()
  vi.useRealTimers()
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('definitions watcher', () => {
  it('tells me when a file deep under sources/ changes on disk', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-watch-')))
    await mkdir(join(root, 'sources', 'github'), { recursive: true })
    await mkdir(join(root, 'routines'), { recursive: true })
    let calls = 0
    const changed = new Promise<void>((done) => {
      watcher = new DefinitionsWatcher({
        root: root as string,
        debounceMs: 20,
        onChange: () => {
          calls += 1
          done()
        }
      })
    })
    watcher?.start()

    // The OS starts watching a moment after `start()`, so keep writing until it sees a change.
    let n = 0
    const writes = setInterval(() => {
      n += 1
      void writeFile(join(root as string, 'sources', 'github', 'source.md'), `edit ${n}\n`)
    }, 50)
    await changed
    clearInterval(writes)
    expect(calls).toBeGreaterThanOrEqual(1)
  })

  it('groups a burst of changes into one, and pokes the same way', () => {
    vi.useFakeTimers()
    const listeners: (() => void)[] = []
    const folders: string[] = []
    const watch: Watch = (folder, onChange) => {
      folders.push(folder)
      listeners.push(onChange)
      return { close: () => undefined }
    }
    const onChange = vi.fn()
    watcher = new DefinitionsWatcher({ root: '/r', debounceMs: 300, onChange, watch })
    watcher.start()
    expect(folders).toEqual(['/r/sources', '/r/routines'])

    listeners[0]()
    vi.advanceTimersByTime(200)
    listeners[1]()
    watcher.poke()
    vi.advanceTimersByTime(299)
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onChange).toHaveBeenCalledTimes(1)

    watcher.poke()
    watcher.stop()
    vi.advanceTimersByTime(1000)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
