import { useEffect } from 'react'
import type { BoardApi } from '@shared/board'

/**
 * While the Board is on screen, asks for fresh data when it opens and each
 * time Daybreak comes back to the front. Main skips the inputs that checked
 * in the last 2 minutes, so this is cheap to call often.
 */
export function useRefreshOnFocus(api: BoardApi): void {
  useEffect(() => {
    const refresh = (): void => {
      if (document.visibilityState === 'hidden') return
      // A failed refresh only means the data is a bit older; the sidebar shows each input's state.
      api.refresh(false).catch(() => {})
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api])
}
