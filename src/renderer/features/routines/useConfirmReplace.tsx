import { useState } from 'react'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'

interface Pending {
  routineId: string
  fresh: boolean
}

/**
 * Wraps "Run now" for routines whose new run replaces older ones. When a run
 * of the routine waits at its gate, it asks first: edits I made there are
 * not saved until I approve, so they would be lost.
 */
export function useConfirmReplace(start: (routineId: string, fresh: boolean) => void): {
  runNow: (routineId: string, fresh?: boolean) => void
  dialog: React.JSX.Element
} {
  const [pending, setPending] = useState<Pending>()
  const runNow = (routineId: string, fresh = false): void => {
    window.daybreak.invoke('pipeline:replacedAtGate', routineId).then(
      (count) => (count > 0 ? setPending({ routineId, fresh }) : start(routineId, fresh)),
      // Can't tell: start anyway, as before this check existed.
      () => start(routineId, fresh)
    )
  }
  const dialog = (
    <ConfirmDialog
      open={pending !== undefined}
      title="Replace the run that waits for you?"
      description="A run of this routine waits at its gate. The new run covers its days too, so it replaces that run, and edits you made there are lost."
      confirm="Run and replace"
      cancel="Cancel"
      onConfirm={() => {
        if (pending) start(pending.routineId, pending.fresh)
        setPending(undefined)
      }}
      onCancel={() => setPending(undefined)}
    />
  )
  return { runNow, dialog }
}
