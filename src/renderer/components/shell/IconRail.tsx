import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Database, History, Repeat, Settings, SquareKanban, Sunrise } from 'lucide-react'
import type { RailScreen } from '@renderer/app/navigation'
import { cn } from '@renderer/lib/utils'

interface RailItem {
  id: RailScreen
  label: string
  icon: LucideIcon
}

const mainItems: RailItem[] = [
  { id: 'board', label: 'Board', icon: SquareKanban },
  { id: 'today', label: 'Today', icon: Sunrise },
  { id: 'history', label: 'History', icon: History },
  { id: 'routines', label: 'Routines', icon: Repeat },
  { id: 'sources', label: 'Sources', icon: Database }
]

const settingsItem: RailItem = { id: 'settings', label: 'Settings', icon: Settings }

export interface IconRailProps {
  selected: RailScreen
  onSelect: (screen: RailScreen) => void
  /** Red pill on Today: open items, the same number as the Dock badge. */
  todayCount: number
  /** Small items above Settings, e.g. what the collapsed sidebar can't show. */
  footer?: ReactNode
}

export function IconRail({
  selected,
  onSelect,
  todayCount,
  footer
}: IconRailProps): React.JSX.Element {
  const button = (item: RailItem): React.JSX.Element => (
    <RailButton
      key={item.id}
      item={item}
      selected={item.id === selected}
      count={item.id === 'today' ? todayCount : 0}
      onClick={() => onSelect(item.id)}
    />
  )
  return (
    <nav
      aria-label="Screens"
      className="flex w-[calc(94px/var(--zoom,1))] shrink-0 flex-col items-center bg-rail pb-3"
    >
      {/* Space for the macOS traffic lights, and a handle to drag the window. */}
      <div className="h-13 w-full shrink-0 [-webkit-app-region:drag]" />
      <div className="flex flex-col gap-3">{mainItems.map(button)}</div>
      <div className="mt-auto flex flex-col items-center gap-3">
        {footer}
        {button(settingsItem)}
      </div>
    </nav>
  )
}

function RailButton({
  item,
  selected,
  count,
  onClick
}: {
  item: RailItem
  selected: boolean
  count: number
  onClick: () => void
}): React.JSX.Element {
  const Icon = item.icon
  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      aria-label={count ? `${item.label}, ${count} open` : item.label}
      onClick={onClick}
      className="group flex w-12 flex-col items-center gap-0.5 outline-none"
    >
      <span
        className={cn(
          'relative flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors group-hover:bg-hover group-hover:text-foreground group-focus-visible:ring-2 group-focus-visible:ring-ring',
          selected && 'bg-selected text-foreground'
        )}
      >
        <Icon className="size-4" />
        {count > 0 ? (
          <span className="absolute -top-1 -right-1.5 min-w-4 rounded-full bg-error px-1 text-center text-2xs leading-4 font-semibold text-white tabular-nums">
            {count}
          </span>
        ) : null}
      </span>
      <span
        className={cn('text-2xs text-muted-foreground', selected && 'font-medium text-foreground')}
      >
        {item.label}
      </span>
    </button>
  )
}
