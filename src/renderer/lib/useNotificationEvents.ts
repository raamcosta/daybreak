import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { RunToOpen } from '@shared/ipc'

/** Shows toasts sent by main and opens the runs they point at. */
export function useNotificationEvents(openRun: (run: RunToOpen) => void): void {
  const openRef = useRef(openRun)
  useEffect(() => {
    openRef.current = openRun
  })

  useEffect(() => {
    const offToast = window.daybreak.on('notifications:toast', ({ title, body, open, tone }) => {
      const show = tone === 'error' ? toast.error : toast
      show(title, {
        description: body,
        action: open ? { label: 'Open', onClick: () => openRef.current(open) } : undefined
      })
    })
    const offOpen = window.daybreak.on('pipeline:open', (run) => openRef.current(run))
    return () => {
      offToast()
      offOpen()
    }
  }, [])
}
