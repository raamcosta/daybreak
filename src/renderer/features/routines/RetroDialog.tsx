import { useEffect, useMemo, useState } from 'react'
import type { RetroScope } from '@shared/builder'
import type { Run } from '@shared/pipeline'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'

export interface RetroDialogProps {
  /** The routine to look back at. Mount the dialog to open it. */
  routine: { id: string; title: string }
  /** The current time unless given. */
  now?: () => Date
  onStart: (scope: Extract<RetroScope, { kind: 'period' }>) => void
  onCancel: () => void
}

/** Asks which days a retro of a routine looks at. It starts at the last retro. */
export function RetroDialog({
  routine,
  now = () => new Date(),
  onStart,
  onCancel
}: RetroDialogProps): React.JSX.Element {
  const today = localDay(now())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [runs, setRuns] = useState<Run[]>()

  const routineId = routine.id
  useEffect(() => {
    let live = true
    window.daybreak.invoke('pipeline:list', { routineId }).then(
      (loaded) => {
        if (!live) return
        setRuns(loaded.entries)
        setFrom(sinceLastRetro(loaded.entries) ?? today)
        setTo(today)
      },
      () => live && setRuns([])
    )
    return () => {
      live = false
    }
    // `today` changes only at midnight; the dialog reads it when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routineId])

  const count = useMemo(
    () => runs?.filter((run) => inPeriod(run.file.forDate, from, to)).length,
    [runs, from, to]
  )

  const valid = from !== '' && to !== '' && from <= to && (count ?? 0) > 0

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Retro of {routine.title}</DialogTitle>
          <DialogDescription>
            A builder chat looks at the runs of these days with you, tells you what it found, and
            proposes changes. It writes nothing until you agree.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-end gap-3">
          <label className="flex flex-1 flex-col gap-1 text-sm">
            From
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            To
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {count === undefined
            ? 'Looking for runs…'
            : count === 0
              ? 'No runs on these days.'
              : `${count} ${count === 1 ? 'run' : 'runs'} on these days.`}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={!valid} onClick={() => onStart({ kind: 'period', from, to })}>
            Start the retro
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The day of the newest retro that ran, so the retro starts where the last one
 * stopped. With no retro yet: the day of the first run.
 */
function sinceLastRetro(runs: Run[]): string | undefined {
  const last = runs.find((run) => run.file.retro && run.file.steps.retro?.state !== 'skipped')
  return last?.file.forDate ?? runs.at(-1)?.file.forDate
}

function inPeriod(day: string, from: string, to: string): boolean {
  return day >= from && day <= to
}

function localDay(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
