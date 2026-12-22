import { CircleAlert, Inbox, Repeat } from 'lucide-react'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { cn } from '@renderer/lib/utils'

export interface SidebarRoutine {
  id: string
  title: string
  /** Unset or unknown: the default routine icon. */
  icon?: string
  /** Steps that wait for me: gates and reports. */
  waiting: number
  failing: boolean
}

export interface TodaySidebarProps {
  /** Sorted by title. */
  routines: SidebarRoutine[]
  /** Undefined: the overview is selected. */
  selectedRoutineId?: string
  onSelect: (routineId: string | undefined) => void
}

/** Every routine like a Slack channel: a count of what waits for me, bold when something does. */
export function TodaySidebar({
  routines,
  selectedRoutineId,
  onSelect
}: TodaySidebarProps): React.JSX.Element {
  const total = routines.reduce((sum, r) => sum + r.waiting, 0)

  return (
    <nav aria-label="Routines" className="space-y-2 px-2 py-1">
      <ul>
        <Row
          icon={<Inbox className="size-3.5" />}
          label="Today"
          waiting={total}
          selected={selectedRoutineId === undefined}
          onClick={() => onSelect(undefined)}
        />
      </ul>
      <section>
        <h2 className="flex items-center gap-1.5 px-1 py-1 text-xs font-medium text-muted-foreground">
          <Repeat className="size-3.5" />
          Routines
        </h2>
        {routines.length === 0 ? (
          <p className="px-1 py-1 text-xs text-muted-foreground">No routines yet.</p>
        ) : (
          <ul>
            {routines.map((routine) => (
              <Row
                key={routine.id}
                icon={<EntryIcon kind="routine" name={routine.icon} className="size-3.5" />}
                label={routine.title}
                waiting={routine.waiting}
                failing={routine.failing}
                selected={selectedRoutineId === routine.id}
                onClick={() => onSelect(routine.id)}
              />
            ))}
          </ul>
        )}
      </section>
    </nav>
  )
}

function rowLabel(label: string, waiting: number, failing?: boolean): string {
  const parts = [label]
  if (waiting > 0) parts.push(`${waiting} waiting`)
  if (failing) parts.push('a run failed')
  return parts.join(', ')
}

function Row({
  icon,
  label,
  waiting,
  failing,
  selected,
  onClick
}: {
  icon: React.ReactNode
  label: string
  waiting: number
  failing?: boolean
  selected: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'page' : undefined}
        aria-label={rowLabel(label, waiting, failing)}
        onClick={onClick}
        className={cn(
          'flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-base text-muted-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
          waiting > 0 && 'font-bold text-foreground',
          selected && 'bg-selected text-foreground'
        )}
      >
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {failing && <CircleAlert aria-hidden className="size-3.5 text-error" />}
        {waiting > 0 && (
          <span className="min-w-4 rounded-full bg-error px-1 text-center text-2xs leading-4 font-semibold text-white tabular-nums">
            {waiting}
          </span>
        )}
      </button>
    </li>
  )
}
