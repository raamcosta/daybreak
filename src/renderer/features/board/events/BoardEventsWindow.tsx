import { useMemo } from 'react'
import { boardApi } from '@shared/board'
import { Toaster } from '@renderer/components/ui/sonner'
import { BoardEventsScreen } from './BoardEventsScreen'

/** The whole page of the Board events window (or browser tab). */
export function BoardEventsWindow(): React.JSX.Element {
  const api = useMemo(() => boardApi(window.daybreak), [])
  return (
    <>
      <BoardEventsScreen api={api} />
      <Toaster />
    </>
  )
}
