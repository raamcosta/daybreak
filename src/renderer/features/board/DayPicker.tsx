import { ChevronLeft, ChevronRight } from 'lucide-react'
import { DAY_PATTERN } from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { onlySaved, setBoardView, shiftDay, useBoardView } from './useBoardView'

/**
 * ‹ day › in the Board's title bar. A past day shows read only, as it was
 * or with today's rules; today is the live board.
 */
export function DayPicker({ today }: { today: string }): React.JSX.Element {
  const { day, mode } = useBoardView()
  const shown = day && day < today ? day : today
  const past = shown !== today
  const savedOnly = past && onlySaved(shown, today)
  const go = (next: string): void => setBoardView({ day: next >= today ? null : next })

  return (
    <div className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="The day before"
        onClick={() => go(shiftDay(shown, -1))}
      >
        <ChevronLeft />
      </Button>
      <label className="relative flex min-w-0 cursor-pointer items-center rounded-md px-1 text-sm text-muted-foreground hover:bg-hover">
        <span className="truncate">{past ? dayName(shown) : `Today, ${dayName(shown)}`}</span>
        <input
          type="date"
          aria-label="Pick a day"
          className="absolute inset-0 cursor-pointer opacity-0"
          max={today}
          value={shown}
          onChange={(event) => {
            if (DAY_PATTERN.test(event.target.value)) go(event.target.value)
          }}
        />
      </label>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="The day after"
        disabled={!past}
        onClick={() => go(shiftDay(shown, 1))}
      >
        <ChevronRight />
      </Button>
      {past && (
        <>
          <Button size="sm" variant="outline" onClick={() => go(today)}>
            Today
          </Button>
          <div
            role="group"
            aria-label="How to show the day"
            className="ml-1 flex rounded-md border p-px"
          >
            <ModeButton
              pressed={savedOnly || mode === 'saved'}
              title="The board saved that day"
              onClick={() => setBoardView({ mode: 'saved' })}
            >
              As it was
            </ModeButton>
            <ModeButton
              pressed={!savedOnly && mode === 'replay'}
              disabled={savedOnly}
              title={
                savedOnly
                  ? "This day's events are no longer kept"
                  : "The day's events again, through today's rules"
              }
              onClick={() => setBoardView({ mode: 'replay' })}
            >
              Today&apos;s rules
            </ModeButton>
          </div>
        </>
      )}
    </div>
  )
}

function ModeButton({
  pressed,
  disabled,
  title,
  onClick,
  children
}: {
  pressed: boolean
  disabled?: boolean
  title: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      title={title}
      className={cn(
        'h-5 rounded-sm px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        pressed ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-hover'
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function dayName(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year, month - 1, day).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  })
}
