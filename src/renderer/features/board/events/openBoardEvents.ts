import type { BoardApi } from '@shared/board'
import { attempt } from '../boardActions'

/** The page shows only Board events for this hash: the window main opens, or a browser tab. */
export const BOARD_EVENTS_HASH = '#board-events'

export function isBoardEventsWindow(location: Pick<Location, 'hash'>): boolean {
  return location.hash === BOARD_EVENTS_HASH
}

/** Opens Board events: its own window in the app, a new tab in browser mode. */
export async function openBoardEvents(api: BoardApi): Promise<void> {
  await attempt('Could not open Board events', async () => {
    const { opened } = await api.openInspector()
    if (opened) return
    const { pathname, search } = window.location
    window.open(`${pathname}${search}${BOARD_EVENTS_HASH}`, '_blank')
  })
}
