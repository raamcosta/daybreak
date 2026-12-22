import { CircleX, FileText, ListChecks, LoaderCircle } from 'lucide-react'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { cn } from '@renderer/lib/utils'
import type { Run, RunRef } from '@shared/pipeline'
import { formatWhen, runKey, runStateLabels, sameRun, type RunRow } from './runModel'

const kindIcons: Record<RunRow['kind'], { icon: typeof FileText; className: string }> = {
  gate: { icon: ListChecks, className: 'text-warning' },
  report: { icon: FileText, className: 'text-info' },
  failed: { icon: CircleX, className: 'text-error' },
  running: { icon: LoaderCircle, className: 'animate-spin text-info' }
}

/** One row like a bot message: the routine, what it needs from me, the time, and a detail line. */
export function RunRowView({
  row,
  selected,
  onClick,
  now,
  routineIcon
}: {
  row: RunRow
  selected: boolean
  onClick: () => void
  now: Date
  /** The routine's icon name; unset shows the default. */
  routineIcon?: string
}): React.JSX.Element {
  const { icon: Icon, className } = kindIcons[row.kind]
  const time = row.run.file.updatedAt
  const needsMe = row.kind === 'gate' || row.kind === 'report'
  return (
    <li>
      <button
        type="button"
        aria-label={`${row.run.routineTitle}: ${row.label}`}
        aria-current={selected ? 'true' : undefined}
        onClick={onClick}
        className={cn(
          'flex w-full gap-2 px-3 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          selected && 'bg-selected hover:bg-selected'
        )}
      >
        <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', className)} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <EntryIcon
              kind="routine"
              name={routineIcon}
              className="size-3.5 shrink-0 self-center text-muted-foreground"
            />
            <span
              className={cn('min-w-0 truncate text-base', needsMe ? 'font-bold' : 'font-medium')}
            >
              {row.run.routineTitle}
            </span>
            <span className="min-w-0 truncate text-sm text-muted-foreground">{row.label}</span>
            <time dateTime={time} className="ml-auto shrink-0 text-xs text-muted-foreground">
              {formatWhen(time, now)}
            </time>
          </span>
          {row.detail && (
            <span
              className={cn(
                'block truncate text-sm',
                row.kind === 'failed' ? 'font-mono text-xs text-error' : 'text-muted-foreground'
              )}
            >
              {row.detail}
            </span>
          )}
        </span>
      </button>
    </li>
  )
}

export function RunRowList({
  rows,
  selectedKey,
  onSelect,
  now,
  icons
}: {
  rows: RunRow[]
  selectedKey?: string
  onSelect: (row: RunRow) => void
  now: Date
  /** Icon names by routine id. */
  icons?: ReadonlyMap<string, string | undefined>
}): React.JSX.Element {
  return (
    <ul>
      {rows.map((row) => (
        <RunRowView
          key={row.key}
          row={row}
          selected={row.key === selectedKey}
          onClick={() => onSelect(row)}
          now={now}
          routineIcon={icons?.get(row.run.ref.routineId)}
        />
      ))}
    </ul>
  )
}

/** A run in one short line: when, how it started, and its state. */
export function RunLine({ run, now }: { run: Run; now: Date }): React.JSX.Element {
  const { file } = run
  return (
    <>
      <time dateTime={file.startedAt} className="shrink-0 tabular-nums">
        {formatWhen(file.startedAt, now)}
      </time>
      <span className="min-w-0 truncate text-muted-foreground">
        {file.trigger === 'manual' ? 'Started by hand' : 'On schedule'}
        {file.fresh && ', fresh data'}
      </span>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
        {runStateLabels[file.state]}
      </span>
    </>
  )
}

/** Runs as short lines, for looking back. */
export function RunList({
  runs,
  selected,
  onSelect,
  now
}: {
  runs: Run[]
  selected?: RunRef
  onSelect: (run: Run) => void
  now: Date
}): React.JSX.Element {
  return (
    <ul>
      {runs.map((run) => {
        const current = sameRun(run.ref, selected)
        return (
          <li key={runKey(run.ref)}>
            <button
              type="button"
              aria-current={current ? 'true' : undefined}
              onClick={() => onSelect(run)}
              className={cn(
                'flex w-full items-baseline gap-2 px-4 py-1 text-left text-sm outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                current && 'bg-selected hover:bg-selected'
              )}
            >
              <RunLine run={run} now={now} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
