import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { boardApi, boardDay, type BoardApi, type BoardSnapshot } from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'

export interface BoardData {
  snapshot?: BoardSnapshot
  error?: string
  api: BoardApi
}

/** How often the "now" durations move on between snapshots. */
export const TICK_MS = 30_000

interface Loaded {
  snapshot?: BoardSnapshot
  error?: string
  /** The page's clock when the snapshot came, so durations can run on from `snapshot.at`. */
  receivedAt: number
}

interface Entry {
  value: Loaded
  listeners: Set<() => void>
  stop: () => void
}

// One load and one subscription per day, however many parts of the screen
// (title bar, sidebar, columns) show it.
const entries = new Map<string, Entry>()

function open(key: string, date: string | undefined): Entry {
  const existing = entries.get(key)
  if (existing) return existing
  const api = boardApi(window.daybreak)
  let live = true
  const entry: Entry = {
    value: { receivedAt: Date.now() },
    listeners: new Set(),
    stop: () => {
      live = false
      off()
    }
  }
  const set = (value: Loaded): void => {
    entry.value = value
    for (const listener of [...entry.listeners]) listener()
  }
  const off = api.onSnapshot((pushed) => {
    // Pushes are always for main's today; the clocks of main and page may differ (the demo).
    if (live && (date === undefined || pushed.date === date)) {
      set({ snapshot: pushed, receivedAt: Date.now() })
    }
  })
  api.getSnapshot(date ?? boardDay(Date.now())).then(
    (loaded) => {
      // A push that came first is newer.
      if (live && !entry.value.snapshot) set({ snapshot: loaded, receivedAt: Date.now() })
    },
    (cause: unknown) => {
      if (live) set({ ...entry.value, error: errorMessage(cause) })
    }
  )
  entries.set(key, entry)
  return entry
}

function subscribe(key: string, date: string | undefined, listener: () => void): () => void {
  const entry = open(key, date)
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
    // Later, so a part that subscribes again at once (a re-render) keeps the same load.
    queueMicrotask(() => {
      if (entry.listeners.size > 0 || entries.get(key) !== entry) return
      entry.stop()
      entries.delete(key)
    })
  }
}

const EMPTY: Loaded = { receivedAt: 0 }

function useLoaded(date?: string): Loaded {
  const key = date ?? 'today'
  const listen = useCallback((listener: () => void) => subscribe(key, date, listener), [key, date])
  return useSyncExternalStore(listen, () => entries.get(key)?.value ?? EMPTY)
}

/**
 * The snapshot of a day (unset: today), kept fresh with the snapshots main
 * pushes. Every caller shares one load and one subscription.
 */
export function useBoardSnapshot(date?: string): BoardData {
  const api = useMemo(() => boardApi(window.daybreak), [])
  const { snapshot, error } = useLoaded(date)
  return { snapshot, error, api }
}

/**
 * The Board's clock: the snapshot's `at`, moved on every 30 s without a new
 * snapshot, so "for 38 min" keeps counting. Follows main's clock, not the
 * page's (the demo's clock reads 15:40).
 */
export function useBoardNow(date?: string): number {
  const { snapshot, receivedAt } = useLoaded(date)
  const [wall, setWall] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setWall(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  if (!snapshot) return wall
  return snapshot.at + Math.max(0, wall - receivedAt)
}
