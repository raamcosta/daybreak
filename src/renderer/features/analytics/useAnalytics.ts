import { useEffect, useState } from 'react'
import type { BoardAnalytics, BoardApi } from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'

/** Time moves on while the tab is open; a minute is fresh enough for charts of whole days. */
export const ANALYTICS_RELOAD_MS = 60_000

export interface AnalyticsState {
  data?: BoardAnalytics
  error?: string
}

/** The numbers for `from`–`to`, loaded again when the range changes and every minute. */
export function useAnalytics(api: BoardApi, from: string, to: string): AnalyticsState {
  const [state, setState] = useState<AnalyticsState & { range?: string }>({})
  const range = `${from}/${to}`
  useEffect(() => {
    let live = true
    const load = (): void => {
      api.analytics({ from, to }).then(
        (data) => {
          if (live) setState({ data, range })
        },
        (error: unknown) => {
          if (live) setState({ error: errorMessage(error), range })
        }
      )
    }
    load()
    const timer = setInterval(load, ANALYTICS_RELOAD_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api, from, to, range])
  // Numbers for the range shown before would sit under the new range's name.
  return state.range === range ? state : {}
}
