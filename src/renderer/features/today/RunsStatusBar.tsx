import { Hourglass, LoaderCircle, Pause } from 'lucide-react'
import type { RunsStatus } from '@shared/runs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { formatClock } from '@renderer/features/runs'

/**
 * What runs now, and a usage-limit pause. One or two lines at the bottom of
 * the sidebar, or with `compact` an icon with a count for the icon rail, with
 * the same lines in its tooltip.
 */
export function RunsStatusBar({
  runs,
  compact
}: {
  runs?: RunsStatus
  compact?: boolean
}): React.JSX.Element | null {
  if (!runs) return null
  const [first, ...others] = runs.running
  const more = others.length + runs.queued.length
  if (!first && !runs.pausedUntil && runs.queued.length === 0) return null

  const paused = runs.pausedUntil && (
    <p className="flex items-center gap-1.5 text-warning" title={runs.pauseReason}>
      <Pause className="size-3.5 shrink-0" />
      <span className="truncate">Paused until {formatClock(runs.pausedUntil)} — usage limit</span>
    </p>
  )
  const waiting = runs.queued.length > 0 && (
    <p className="text-muted-foreground">
      {runs.queued.length} {runs.queued.length === 1 ? 'run' : 'runs'} waiting
    </p>
  )
  const running = first && (
    <p className="flex items-center gap-1.5 text-muted-foreground">
      <LoaderCircle className="size-3.5 shrink-0 animate-spin text-info" />
      <span className="truncate">{first.label}</span>
      {more > 0 && <span className="ml-auto shrink-0 tabular-nums">+{more}</span>}
    </p>
  )

  if (!compact) {
    return (
      <div role="status" aria-label="Runs" className="space-y-0.5 px-3 py-2 text-xs">
        {paused}
        {running || waiting}
      </div>
    )
  }

  const total = runs.running.length + runs.queued.length
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="status"
          aria-label="Runs"
          tabIndex={0}
          className="relative flex size-8 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          {runs.pausedUntil ? (
            <Pause className="size-4 text-warning" />
          ) : first ? (
            <LoaderCircle className="size-4 animate-spin text-info" />
          ) : (
            <Hourglass className="size-4" />
          )}
          {total > 0 && (
            <span className="absolute -top-1 -right-1.5 min-w-4 rounded-full bg-info px-1 text-center text-2xs leading-4 font-semibold text-white tabular-nums">
              {total}
            </span>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-64 space-y-0.5 [&_p]:text-background">
        {paused}
        {running || waiting}
      </TooltipContent>
    </Tooltip>
  )
}
