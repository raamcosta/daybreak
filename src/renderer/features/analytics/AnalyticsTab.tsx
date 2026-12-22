import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  boardDay,
  type AnalyticsDay,
  type AnalyticsKey,
  type BoardApi,
  type BoardAnalytics
} from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { formatDuration } from '../board/boardModel'
import {
  NO_TOPIC,
  formatUsd,
  labelSlices,
  rangeFor,
  topicSlices,
  shortDayName,
  totalOf,
  yearRange,
  type RangeKind,
  type Series,
  type ShareBy
} from './analyticsModel'
import { DayBars } from './DayBars'
import { LabelItems, ShareDonut, TopicItems } from './ShareDonut'
import { useAnalytics } from './useAnalytics'
import { YearGrid } from './YearGrid'

export interface AnalyticsTabProps {
  api: BoardApi
  /** The Board's clock, so "today" is main's today. */
  now: number
  /** A day in a chart was clicked. Unset: clicking does nothing. */
  onOpenDay?: (day: string) => void
}

/** How I spend my time, by card label: per day, as shares of a range, and over the year. */
export function AnalyticsTab({ api, now, onOpenDay }: AnalyticsTabProps): React.JSX.Element {
  const today = boardDay(now)
  const [kind, setKind] = useState<RangeKind>('week')
  const [offset, setOffset] = useState(0)
  const [series, setSeries] = useState<Series>('mine')
  const [selected, setSelected] = useState<string | null>(null)
  const [shareBy, setShareBy] = useState<ShareBy>('label')
  const range = rangeFor(kind, offset, today)
  const year = yearRange(today)
  const shown = useAnalytics(api, range.from, range.to)
  const yearly = useAnalytics(api, year.from, year.to)
  const openDay = (day: string): void => onOpenDay?.(day)

  const changeKind = (next: RangeKind): void => {
    setKind(next)
    setOffset(0)
  }

  return (
    <section aria-label="Analytics" className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Range"
          value={kind}
          options={[
            { value: 'week', name: 'Week' },
            { value: 'month', name: 'Month' }
          ]}
          onChange={changeKind}
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={kind === 'week' ? 'Previous week' : 'Previous month'}
          onClick={() => setOffset(offset - 1)}
        >
          <ChevronLeft />
        </Button>
        <span className="min-w-28 text-center text-sm font-semibold tabular-nums">
          {range.name}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={kind === 'week' ? 'Next week' : 'Next month'}
          disabled={offset >= 0}
          onClick={() => setOffset(offset + 1)}
        >
          <ChevronRight />
        </Button>
        {offset !== 0 && (
          <Button size="sm" variant="ghost" onClick={() => setOffset(0)}>
            {kind === 'week' ? 'This week' : 'This month'}
          </Button>
        )}
        <span className="flex-1" />
        <Segmented
          label="Whose time"
          value={series}
          options={[
            { value: 'mine', name: 'You' },
            { value: 'agents', name: 'Agents' }
          ]}
          onChange={setSeries}
        />
      </div>

      {shown.error && (
        <p role="alert" className="text-sm text-error">
          {shown.error}
        </p>
      )}
      {!shown.data && !shown.error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {shown.data && (
        <RangeView
          data={shown.data}
          series={series}
          today={today}
          shareBy={shareBy}
          onShareBy={(next) => {
            setShareBy(next)
            setSelected(null)
          }}
          selected={selected}
          onSelect={setSelected}
          onOpenDay={openDay}
        />
      )}

      <Panel title="Your year" hint="Each square is a day, darker the longer you worked">
        {yearly.error && <p className="text-sm text-error">{yearly.error}</p>}
        {yearly.data ? (
          <YearGrid days={yearly.data.days} today={today} onOpenDay={openDay} />
        ) : (
          !yearly.error && <p className="text-sm text-muted-foreground">Loading…</p>
        )}
      </Panel>
    </section>
  )
}

function RangeView({
  data,
  series,
  today,
  shareBy,
  onShareBy,
  selected,
  onSelect,
  onOpenDay
}: {
  data: BoardAnalytics
  series: Series
  today: string
  shareBy: ShareBy
  onShareBy: (shareBy: ShareBy) => void
  selected: string | null
  onSelect: (id: string | null) => void
  onOpenDay: (day: string) => void
}): React.JSX.Element {
  const times = series === 'mine' ? data.mine : data.agents
  const slices =
    shareBy === 'label'
      ? labelSlices(times)
      : topicSlices(series === 'mine' ? data.mineByTopic : data.agentsByTopic, data.topics)
  const picked = slices.find((slice) => slice.id === selected) ?? null
  const shareName = shareBy === 'label' ? 'Share by label' : 'Share by topic'
  const mineTotal = totalOf(data.mine)
  const msOf = (key: AnalyticsKey): number => data.mine.find((time) => time.key === key)?.ms ?? 0
  const workNoCard = msOf('work-no-card')
  const noCard = msOf('no-card') + workNoCard

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Figure name="Your time" value={formatDuration(mineTotal)} />
        <Figure
          name="Not on a card"
          value={mineTotal > 0 ? `${Math.round((noCard / mineTotal) * 100)}%` : '–'}
          hint={
            workNoCard > 0
              ? `${formatDuration(noCard)}, ${formatDuration(workNoCard)} of it in work apps`
              : formatDuration(noCard)
          }
        />
        <Figure name="Agent time" value={formatDuration(totalOf(data.agents))} />
        <CostFigure days={data.days} keptFrom={data.costKeptFrom} />
      </div>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel
          title={series === 'mine' ? 'Your time per day' : 'Agent time per day'}
          hint="Click a day to open it"
        >
          <DayBars days={data.days} series={series} today={today} onOpenDay={onOpenDay} />
        </Panel>
        <Panel
          title={shareName}
          hint={`Click a ${shareBy} to see its cards`}
          action={
            <Segmented
              label="Split by"
              value={shareBy}
              options={[
                { value: 'label', name: 'By label' },
                { value: 'topic', name: 'By topic' }
              ]}
              onChange={onShareBy}
            />
          }
        >
          {slices.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {series === 'mine'
                ? 'No time tracked in this range.'
                : 'No agent time in this range.'}
            </p>
          ) : (
            <>
              <ShareDonut
                slices={slices}
                series={series}
                name={shareName}
                selected={picked?.id ?? null}
                onSelect={onSelect}
              />
              {picked && shareBy === 'label' && (
                <LabelItems label={picked.id as AnalyticsKey} items={data.items} series={series} />
              )}
              {picked && shareBy === 'topic' && (
                <TopicItems
                  topicId={picked.id === NO_TOPIC ? null : picked.id}
                  name={picked.name}
                  items={data.items}
                  series={series}
                />
              )}
            </>
          )}
        </Panel>
      </div>
    </>
  )
}

/** What the Board's own Claude runs cost over the range, with a tiny bar per day. */
function CostFigure({
  days,
  keptFrom
}: {
  days: AnalyticsDay[]
  keptFrom: string
}): React.JSX.Element {
  const known = days.filter((day) => day.costUsd !== null)
  const total = known.reduce((sum, day) => sum + (day.costUsd ?? 0), 0)
  const highest = Math.max(0, ...known.map((day) => day.costUsd ?? 0))
  const missing = known.length < days.length
  return (
    <div
      aria-label="Daybreak cost"
      className="flex min-w-44 flex-1 items-end gap-3 rounded-lg border bg-card px-3 py-2"
    >
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">Daybreak cost</p>
        <p className="text-base font-semibold tabular-nums">
          {known.length === 0 ? '–' : formatUsd(total)}
        </p>
        <p className="truncate text-2xs text-muted-foreground">
          {missing
            ? `AI runs are kept from ${shortDayName(keptFrom)}`
            : `${formatUsd(total / Math.max(1, known.length))} a day`}
        </p>
      </div>
      <div aria-hidden className="flex h-8 max-w-48 min-w-0 flex-1 items-end gap-px">
        {days.map((day) => (
          <i
            key={day.day}
            title={
              day.costUsd === null
                ? `${shortDayName(day.day)}: not kept`
                : `${shortDayName(day.day)}: ${formatUsd(day.costUsd)}`
            }
            className="block min-w-0 flex-1 rounded-t-[2px] bg-warning"
            style={{
              height: highest > 0 && day.costUsd ? `${(day.costUsd / highest) * 100}%` : '1px',
              opacity: day.costUsd === null ? 0.2 : 0.8
            }}
          />
        ))}
      </div>
    </div>
  )
}

function Figure({
  name,
  value,
  hint
}: {
  name: string
  value: string
  hint?: string
}): React.JSX.Element {
  return (
    <div aria-label={name} className="min-w-28 rounded-lg border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{name}</p>
      <p className="text-base font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-2xs text-muted-foreground tabular-nums">{hint}</p>}
    </div>
  )
}

function Panel({
  title,
  hint,
  action,
  children
}: {
  title: string
  hint?: string
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border bg-card p-3">
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>}
        {action && <span className="ml-auto shrink-0">{action}</span>}
      </div>
      {children}
    </section>
  )
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: { value: T; name: string }[]
  onChange: (value: T) => void
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} className="flex rounded-md bg-muted p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-5 rounded-sm px-2 text-xs font-medium text-muted-foreground',
            value === option.value && 'bg-background text-foreground shadow-xs'
          )}
        >
          {option.name}
        </button>
      ))}
    </div>
  )
}
