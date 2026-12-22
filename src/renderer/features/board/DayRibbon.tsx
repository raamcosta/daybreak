import { memo, useEffect, useRef, useState } from 'react'
import { boardDay, dayRange, isWorkContext, type BoardSnapshot, type Span } from '@shared/board'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { LinkTimeMenu, type TimeTarget } from './LinkTimeMenu'
import {
  UNLINKED_COLOUR,
  formatClock,
  formatDuration,
  panView,
  ribbonRange,
  ribbonTicks,
  spanMs,
  taskColour,
  dayBegan,
  zoomView,
  type RibbonRange
} from './boardModel'

const HATCH = 'repeating-linear-gradient(45deg, transparent 0 4px, var(--idle) 4px 8px)'
const HATCH_LEGEND = 'repeating-linear-gradient(45deg, transparent 0 3px, var(--input) 3px 6px)'
const PRIVATE = 'color-mix(in srgb, var(--muted-foreground) 35%, transparent)'

export type LinkTime = (span: Span, target: TimeTarget) => Promise<void>

/**
 * My day as a band of time, coloured by task, with a thin strip for agent time
 * below it. With `onLinkTime`, clicking a stretch of mine puts it on a task,
 * takes it off its task, or marks it away.
 */
export const DayRibbon = memo(function DayRibbon({
  snapshot,
  now,
  onLinkTime
}: {
  snapshot: BoardSnapshot
  now: number
  onLinkTime?: LinkTime
}): React.JSX.Element {
  const [picking, setPicking] = useState<string | null>(null)
  const { start: dayStart } = dayRange(snapshot.date)
  const full = ribbonRange(snapshot, now, dayStart)
  const [zoom, setZoom] = useState<RibbonRange | null>(null)
  // The day grows as time passes, so a saved zoom is kept inside it.
  const range = zoom ? zoomView(full, zoom, 0, 1) : full
  const zoomed = range.start !== full.start || range.end !== full.end
  const width = range.end - range.start
  const at = (ms: number): number => ((ms - range.start) / width) * 100
  const band = useRef<HTMLDivElement>(null)
  const latest = useRef({ full, range })
  useEffect(() => {
    latest.current = { full, range }
  })
  useEffect(() => {
    const element = band.current
    if (!element) return
    // React's wheel listener is passive, so it could not keep the page from scrolling.
    const onWheel = (event: WheelEvent): void => {
      const { full, range } = latest.current
      const box = element.getBoundingClientRect()
      const scale = event.deltaMode === 1 ? 16 : 1
      const sideways = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
      if (Math.abs(sideways) > Math.abs(event.shiftKey ? 0 : event.deltaY)) {
        event.preventDefault()
        if (box.width > 0) setZoom(panView(full, range, (sideways * scale) / box.width))
        return
      }
      const isFull = range.start === full.start && range.end === full.end
      if (event.deltaY === 0 || (isFull && event.deltaY > 0)) return
      event.preventDefault()
      const anchor = box.width > 0 ? (event.clientX - box.left) / box.width : 0.5
      const factor = Math.exp(event.deltaY * scale * 0.002)
      setZoom(zoomView(full, range, Math.min(1, Math.max(0, anchor)), factor))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])
  const cards = new Map(snapshot.cards.map((card) => [card.id, card]))
  const mine = snapshot.spans.filter((span) => span.kind !== 'agent')
  const agents = snapshot.spans.filter((span) => span.kind === 'agent')
  const ticks = ribbonTicks(range, dayStart)
  const began = dayBegan(snapshot, now)
  const showNow = now >= range.start && now <= range.end && snapshot.date === boardDay(now)

  const placed = (span: Span): { left: string; width: string } | null => {
    const idle = span.kind === 'away' || span.kind === 'paused'
    if (idle && began === null) return null
    const from = Math.max(span.start, range.start, idle && began !== null ? began : -Infinity)
    const to = Math.min(span.end ?? now, now, range.end)
    if (to <= from) return null
    return { left: `${at(from)}%`, width: `${((to - from) / width) * 100}%` }
  }

  const segmentStyle = (span: Span): React.CSSProperties => {
    switch (span.kind) {
      case 'away':
      case 'paused':
        return { background: HATCH }
      case 'private':
        return { background: PRIVATE }
      default: {
        const card = span.cardId ? cards.get(span.cardId) : undefined
        return { background: card ? taskColour(card.colour) : UNLINKED_COLOUR }
      }
    }
  }

  const segmentName = (span: Span): string => {
    switch (span.kind) {
      case 'away':
        return 'Away'
      case 'paused':
        return 'Tracking paused'
      case 'private':
        return 'Private'
      default: {
        const card = span.cardId ? cards.get(span.cardId) : undefined
        if (card) return card.title
        if (span.kind === 'agent') return 'Agent'
        return isWorkContext(span.context, snapshot.settings.workApps)
          ? 'Work, not linked to a task'
          : 'Not linked to a task'
      }
    }
  }

  const tooltip = (span: Span): React.JSX.Element => (
    <div className="space-y-0.5">
      <p className="font-semibold">{segmentName(span)}</p>
      {span.kind === 'me' || span.kind === 'agent' ? <p>{span.label}</p> : null}
      <p className="tabular-nums opacity-80">
        {formatClock(span.start)}–{span.end === null ? 'now' : formatClock(span.end)} ·{' '}
        {formatDuration(spanMs(span, now))}
      </p>
    </div>
  )

  return (
    <section aria-label="Your day" className="border-b px-4 pt-2.5 pb-3">
      <div className="mb-1.5 flex justify-between text-xs text-muted-foreground">
        <span>Your day</span>
        <span className="flex gap-2 tabular-nums">
          {formatClock(range.start)} to {formatClock(range.end)}
          {zoomed && (
            <button
              type="button"
              className="text-foreground underline-offset-2 hover:underline"
              onClick={() => setZoom(null)}
            >
              Show the whole day
            </button>
          )}
        </span>
      </div>
      <div
        ref={band}
        data-testid="day-band"
        title={zoomed ? undefined : 'Scroll to zoom in'}
        onDoubleClick={() => setZoom(null)}
      >
        <div className="relative h-[22px] rounded-[5px] bg-idle">
          <div className="absolute inset-0 overflow-hidden rounded-[5px]">
            {mine.map((span) => {
              const box = placed(span)
              if (!box) return null
              const name = `${segmentName(span)}, ${formatClock(span.start)} to ${span.end === null ? 'now' : formatClock(span.end)}`
              const className = 'absolute inset-y-0 border-r border-background'
              const style = { ...box, ...segmentStyle(span) }
              if (!onLinkTime || span.kind !== 'me') {
                return (
                  <Tooltip key={span.id}>
                    <TooltipTrigger asChild>
                      <div role="img" aria-label={name} className={className} style={style} />
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{tooltip(span)}</TooltipContent>
                  </Tooltip>
                )
              }
              return (
                <Popover
                  key={span.id}
                  open={picking === span.id}
                  onOpenChange={(open) => setPicking(open ? span.id : null)}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${name}. Put it on a task`}
                          className={`${className} cursor-pointer hover:brightness-110`}
                          style={style}
                        />
                      </PopoverTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{tooltip(span)}</TooltipContent>
                  </Tooltip>
                  <PopoverContent side="bottom" className="w-72 p-3">
                    <LinkTimeMenu
                      span={span}
                      cards={snapshot.cards}
                      onPick={(target) => {
                        setPicking(null)
                        void onLinkTime(span, target)
                      }}
                    />
                  </PopoverContent>
                </Popover>
              )
            })}
          </div>
          {showNow && (
            <div
              aria-label={`Now, ${formatClock(now)}`}
              role="img"
              className="absolute -top-[3px] -bottom-[3px] w-0.5 rounded-[1px] bg-error"
              style={{ left: `${at(now)}%` }}
            />
          )}
        </div>
        <div className="relative mt-1 h-1.5">
          {agents.map((span) => {
            const box = placed(span)
            if (!box) return null
            return (
              <Tooltip key={span.id}>
                <TooltipTrigger asChild>
                  <i
                    role="img"
                    aria-label={`Agent on ${segmentName(span)}`}
                    className="absolute h-1.5 rounded-[3px] bg-agent opacity-55"
                    style={box}
                  />
                </TooltipTrigger>
                <TooltipContent side="bottom">{tooltip(span)}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
        <div aria-hidden className="relative h-3.5 text-2xs text-muted-foreground tabular-nums">
          {ticks.map((tick) => (
            <span
              key={tick.at}
              className="absolute top-0.5"
              style={{
                left: `${at(tick.at)}%`,
                transform: tick.at === range.start ? undefined : 'translateX(-50%)'
              }}
            >
              {tick.label}
            </span>
          ))}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-3.5 text-xs text-muted-foreground">
        <Legend swatch={<i className="size-[7px] rounded-full bg-t1" />}>Colour = task</Legend>
        <Legend swatch={<i className="h-1.5 w-3.5 rounded-[3px] bg-agent opacity-55" />}>
          Agents working
        </Legend>
        <Legend
          swatch={<i className="h-2 w-3.5 rounded-xs" style={{ background: HATCH_LEGEND }} />}
        >
          Away or paused
        </Legend>
        <Legend swatch={<i className="h-2 w-3.5 rounded-xs" style={{ background: PRIVATE }} />}>
          Private
        </Legend>
        <Legend
          swatch={<i className="h-2 w-3.5 rounded-xs" style={{ background: UNLINKED_COLOUR }} />}
        >
          Not linked
        </Legend>
      </div>
    </section>
  )
})

function Legend({
  swatch,
  children
}: {
  swatch: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="flex items-center gap-[5px]">
      {swatch}
      {children}
    </span>
  )
}
