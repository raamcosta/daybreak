import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  HISTORY_DAYS,
  dayRange,
  snapshotOfRecord,
  type BoardApi,
  type BoardSnapshot,
  type PastDay,
  type PastDayMode
} from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'
import { useBoardNow, useBoardSnapshot } from './useBoardSnapshot'

/** Which day the Board shows. `day` null: today, live. */
export interface BoardView {
  day: string | null
  mode: PastDayMode
}

// The day picker sits in the title bar, apart from the columns and the sidebar, so they meet here.
// The saved board is the default because it shows at once; a replay can take seconds.
let view: BoardView = { day: null, mode: 'saved' }
const listeners = new Set<() => void>()

/** Going back to today also goes back to the default way to show a past day. */
export function setBoardView(next: Partial<BoardView>): void {
  view = { ...view, ...(next.day === null && { mode: 'saved' }), ...next }
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBoardView(): BoardView {
  return useSyncExternalStore(subscribe, () => view)
}

/** Days this long ago or more have no raw events left, so only their saved board. */
export function onlySaved(day: string, today: string): boolean {
  return dayRange(today).start - dayRange(day).start >= HISTORY_DAYS * 24 * 60 * 60 * 1000
}

/** The mode a day can be shown in: "Today's rules" only while its events are kept. */
export function modeFor(day: string, today: string, mode: PastDayMode): PastDayMode {
  return onlySaved(day, today) ? 'saved' : mode
}

const loaded = new Map<string, PastDay>()
// The screen and the sidebar both show the day; they share one request.
const loading = new Map<string, Promise<PastDay>>()

interface PastLoad {
  past?: PastDay
  error?: string
}

function load(api: BoardApi, key: string, day: string, mode: PastDayMode): Promise<PastDay> {
  let request = loading.get(key)
  if (!request) {
    request = api.pastDay({ date: day, mode }).then(
      (past) => {
        loading.delete(key)
        // An empty answer may fill in later (a board saved on quit), so it is not kept.
        if (past.record) loaded.set(key, past)
        return past
      },
      (cause: unknown) => {
        loading.delete(key)
        throw cause
      }
    )
    loading.set(key, request)
  }
  return request
}

/** A past day from main, kept once loaded: past days don't change. */
function usePastDay(api: BoardApi, day: string | null, mode: PastDayMode): PastLoad {
  const key = day ? `${day}\n${mode}` : null
  const [state, setState] = useState<{ key: string | null } & PastLoad>({ key: null })
  useEffect(() => {
    if (!key || !day) return
    if (loaded.has(key)) return
    let live = true
    load(api, key, day, mode).then(
      (past) => {
        if (live) setState({ key, past })
      },
      (cause: unknown) => {
        if (live) setState({ key, error: errorMessage(cause) })
      }
    )
    return () => {
      live = false
    }
  }, [api, key, day, mode])
  if (!key) return {}
  const cached = loaded.get(key)
  if (cached) return { past: cached }
  return state.key === key ? { past: state.past, error: state.error } : {}
}

export interface ViewedBoard {
  /** Today's live snapshot, or the past day's board shown like one. */
  snapshot?: BoardSnapshot
  /** Today's live snapshot, whatever is shown. */
  live?: BoardSnapshot
  now: number
  api: BoardApi
  error?: string
  /** Set while a past day is shown. */
  past: { day: string; mode: PastDayMode; result?: PastDay } | null
}

/** What the Board screen shows: today live, or the past day picked in the title bar. */
export function useViewedBoard(): ViewedBoard {
  const { snapshot: live, error, api } = useBoardSnapshot()
  const liveNow = useBoardNow()
  const { day, mode: picked } = useBoardView()
  const today = live?.date
  const pastDay = day && today && day < today ? day : null
  const mode = pastDay && today ? modeFor(pastDay, today, picked) : picked
  const load = usePastDay(api, pastDay, mode)
  const shown = useMemo(
    () =>
      load.past?.record && live ? snapshotOfRecord(load.past.record, live.settings) : undefined,
    [load.past, live]
  )
  if (!pastDay) return { snapshot: live, live, now: liveNow, api, error, past: null }
  return {
    snapshot: shown,
    live,
    now: shown?.at ?? liveNow,
    api,
    error: load.error,
    past: { day: pastDay, mode, result: load.past }
  }
}

/** The day `days` after `day` (before, when negative). */
export function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number)
  const next = new Date(year, month - 1, date + days)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`
}

/** Back to today, live, and forgets loaded days. For tests. */
export function resetBoardView(): void {
  loaded.clear()
  loading.clear()
  setBoardView({ day: null })
}
