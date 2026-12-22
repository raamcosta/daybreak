import { useState } from 'react'
import { dayRange, type AnalyticsDay } from '@shared/board'
import { activityLevel, daySummary } from './analyticsModel'

// Made once: a new formatter for each date is slow enough to feel in a long list.
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short' })

const LEVEL_COLOURS = [
  'var(--idle)',
  'color-mix(in srgb, var(--success) 28%, transparent)',
  'color-mix(in srgb, var(--success) 50%, transparent)',
  'color-mix(in srgb, var(--success) 75%, transparent)',
  'var(--success)'
]

const ROW_NAMES = ['Mon', '', 'Wed', '', 'Fri', '', '']

/**
 * A square per day for the last year, a column per week, darker the longer I
 * was at work. `days` starts on a Monday.
 */
export function YearGrid({
  days,
  today,
  onOpenDay
}: {
  days: AnalyticsDay[]
  today: string
  onOpenDay: (day: string) => void
}): React.JSX.Element {
  const [hovered, setHovered] = useState<AnalyticsDay | null>(null)
  const weeks: AnalyticsDay[][] = []
  for (let index = 0; index < days.length; index += 7) weeks.push(days.slice(index, index + 7))
  const columns = `repeat(${weeks.length}, minmax(0, 1fr))`
  const monthOf = (day: string): string => MONTH.format(new Date(dayRange(day).start))

  return (
    <div>
      <div className="flex gap-1.5">
        <div
          aria-hidden
          className="grid shrink-0 grid-rows-7 gap-[3px] pt-4 text-2xs leading-none text-muted-foreground"
        >
          {ROW_NAMES.map((name, index) => (
            <span key={index} className="flex h-2.5 items-center">
              {name}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            aria-hidden
            className="grid h-4 text-2xs text-muted-foreground"
            style={{ gridTemplateColumns: columns }}
          >
            {weeks.map((week, index) => (
              <span key={week[0].day} className="overflow-visible whitespace-nowrap">
                {index > 0 && monthOf(week[0].day) !== monthOf(weeks[index - 1][0].day)
                  ? monthOf(week[0].day)
                  : ''}
              </span>
            ))}
          </div>
          <div
            role="group"
            aria-label="Your year"
            className="grid grid-flow-col grid-rows-7 gap-[3px]"
            style={{ gridTemplateColumns: columns }}
            onMouseLeave={() => setHovered(null)}
          >
            {days.map((day) =>
              day.day > today ? (
                <span key={day.day} aria-hidden className="h-2.5" />
              ) : (
                <button
                  key={day.day}
                  type="button"
                  title={daySummary(day)}
                  aria-label={daySummary(day)}
                  onMouseEnter={() => setHovered(day)}
                  onFocus={() => setHovered(day)}
                  onClick={() => onOpenDay(day.day)}
                  className="h-2.5 w-full max-w-2.5 justify-self-center rounded-[2px] outline-offset-1 hover:outline hover:outline-foreground/40"
                  style={{ background: LEVEL_COLOURS[activityLevel(day.activeMs)] }}
                />
              )
            )}
          </div>
        </div>
      </div>
      <div className="mt-1.5 flex items-center gap-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" aria-live="polite">
          {hovered ? daySummary(hovered) : 'Point at a day to see it; click to open it.'}
        </span>
        <span className="flex items-center gap-[3px]" aria-hidden>
          Less
          {LEVEL_COLOURS.map((colour) => (
            <i key={colour} className="size-2.5 rounded-[2px]" style={{ background: colour }} />
          ))}
          More
        </span>
      </div>
    </div>
  )
}
