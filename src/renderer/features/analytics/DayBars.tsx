import type { AnalyticsDay } from '@shared/board'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { cn } from '@renderer/lib/utils'
import { formatDuration } from '../board/boardModel'
import {
  KEY_COLOURS,
  byKeyOrder,
  hourScale,
  keyName,
  seriesOf,
  shortDayName,
  totalOf,
  type Series
} from './analyticsModel'

const HOUR = 60 * 60_000

/** One bar per day, stacked by label. A day can be clicked to open its board. */
export function DayBars({
  days,
  series,
  today,
  onOpenDay
}: {
  days: AnalyticsDay[]
  series: Series
  today: string
  onOpenDay: (day: string) => void
}): React.JSX.Element {
  const totals = days.map((day) => totalOf(seriesOf(day, series)))
  const { top, step } = hourScale(Math.max(0, ...totals))
  const lines: number[] = []
  for (let at = step; at <= top; at += step) lines.push(at)
  const narrow = days.length > 10

  return (
    <div className="flex gap-2">
      <div
        aria-hidden
        className="relative h-44 w-6 shrink-0 text-right text-2xs text-muted-foreground tabular-nums"
      >
        {lines.map((at) => (
          <span
            key={at}
            className="absolute right-0 translate-y-1/2"
            style={{ bottom: `${(at / top) * 100}%` }}
          >
            {at / HOUR}h
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative h-44 border-b border-border">
          {lines.map((at) => (
            <div
              key={at}
              aria-hidden
              className="absolute inset-x-0 border-t border-dashed border-border"
              style={{ bottom: `${(at / top) * 100}%` }}
            />
          ))}
          <div className={cn('absolute inset-0 flex items-end', narrow ? 'gap-0.5' : 'gap-2')}>
            {days.map((day, index) => {
              const times = byKeyOrder(seriesOf(day, series))
              const total = totals[index]
              const future = day.day > today
              const label = `${shortDayName(day.day)}: ${formatDuration(total)}${
                series === 'agents' ? ' of agent time' : ''
              }`
              return (
                <Tooltip key={day.day}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={label}
                      disabled={future}
                      onClick={() => onOpenDay(day.day)}
                      className="flex h-full min-w-0 flex-1 justify-center rounded-t-[3px] hover:bg-hover disabled:hover:bg-transparent"
                    >
                      <span className="flex h-full w-full max-w-14 flex-col-reverse">
                        {times.map((time) => (
                          <i
                            key={time.key}
                            className="block border-t border-background first:rounded-none last:rounded-t-[3px]"
                            style={{
                              height: `${(time.ms / top) * 100}%`,
                              background: KEY_COLOURS[time.key]
                            }}
                          />
                        ))}
                      </span>
                    </button>
                  </TooltipTrigger>
                  {!future && (
                    <TooltipContent side="top">
                      <p className="font-semibold">{label}</p>
                      {times.length > 0 && (
                        <ul className="mt-0.5 space-y-px">
                          {seriesOf(day, series).map((time) => (
                            <li key={time.key} className="flex items-center gap-1.5">
                              <i
                                className="size-2 rounded-xs"
                                style={{ background: KEY_COLOURS[time.key] }}
                              />
                              <span className="flex-1">{keyName(time.key)}</span>
                              <span className="tabular-nums opacity-80">
                                {formatDuration(time.ms)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="mt-0.5 opacity-70">Click to open the day</p>
                    </TooltipContent>
                  )}
                </Tooltip>
              )
            })}
          </div>
        </div>
        <div
          aria-hidden
          className={cn(
            'mt-1 flex text-2xs text-muted-foreground tabular-nums',
            narrow ? 'gap-0.5' : 'gap-2'
          )}
        >
          {days.map((day) => (
            <span
              key={day.day}
              className={cn(
                'min-w-0 flex-1 truncate text-center',
                day.day === today && 'font-semibold text-foreground'
              )}
            >
              {narrow ? Number(day.day.slice(8)) : shortDayName(day.day).replace(/ \S+$/, '')}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}
