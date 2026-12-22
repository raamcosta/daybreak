import { useEffect, useState } from 'react'
import type { BoardApi, BoardInspectUpdate } from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'
import { FIRST_LOAD, merge, type InspectState } from './eventsModel'

export interface BoardEvents {
  state?: InspectState
  error?: string
}

/** The latest events, trail entries and thinking, kept up to date while the window is open. */
export function useBoardEvents(api: BoardApi): BoardEvents {
  const [loaded, setLoaded] = useState<BoardEvents>({})

  useEffect(() => {
    let live = true
    // Updates that come before the first load are kept and added after it.
    let early: BoardInspectUpdate[] = []
    let ready = false
    const stop = api.onInspector((update) => {
      if (!live) return
      if (!ready) {
        early.push(update)
        return
      }
      setLoaded((current) => (current.state ? { state: merge(current.state, update) } : current))
    })
    api.inspect(FIRST_LOAD).then(
      (first) => {
        if (!live) return
        ready = true
        const state = early.reduce(merge, first)
        early = []
        setLoaded({ state })
      },
      (error: unknown) => {
        if (live) setLoaded({ error: errorMessage(error) })
      }
    )
    return () => {
      live = false
      stop()
    }
  }, [api])

  return loaded
}
