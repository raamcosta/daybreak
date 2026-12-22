import type { AnalyticsItem, AnalyticsKey } from '@shared/board'
import { cn } from '@renderer/lib/utils'
import { formatDuration } from '../board/boardModel'
import { keyName, type Series, type Slice } from './analyticsModel'

const RADIUS = 46
const CIRCLE = 2 * Math.PI * RADIUS
/** More than this would push the rest of the tab far down. */
const MAX_ITEMS = 12

/** Each slice's share of the range, as a ring. A slice or legend row picks it. */
export function ShareDonut({
  slices,
  series,
  name,
  selected,
  onSelect
}: {
  slices: Slice[]
  series: Series
  /** e.g. "Share by label". */
  name: string
  selected: string | null
  onSelect: (id: string | null) => void
}): React.JSX.Element {
  const total = slices.reduce((sum, slice) => sum + slice.ms, 0)
  const pick = (id: string): void => onSelect(id === selected ? null : id)
  const lengths = slices.map((slice) => (total > 0 ? (slice.ms / total) * CIRCLE : 0))
  const offsets = lengths.map((_, index) => lengths.slice(0, index).reduce((a, b) => a + b, 0))
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 120 120" className="size-32 shrink-0" role="group" aria-label={name}>
        <circle cx="60" cy="60" r={RADIUS} fill="none" stroke="var(--idle)" strokeWidth="16" />
        {slices.map((slice, index) => (
          <circle
            key={slice.id}
            role="button"
            tabIndex={-1}
            aria-label={`${slice.name}: ${formatDuration(slice.ms)}`}
            cx="60"
            cy="60"
            r={RADIUS}
            fill="none"
            stroke={slice.colour}
            strokeWidth={selected === slice.id ? 20 : 16}
            strokeDasharray={`${lengths[index]} ${CIRCLE}`}
            strokeDashoffset={-offsets[index]}
            transform="rotate(-90 60 60)"
            className={cn(
              'cursor-pointer transition-opacity',
              selected && selected !== slice.id && 'opacity-35'
            )}
            onClick={() => pick(slice.id)}
          >
            <title>{`${slice.name}: ${formatDuration(slice.ms)}`}</title>
          </circle>
        ))}
        <text
          x="60"
          y="58"
          textAnchor="middle"
          className="fill-foreground text-[15px] font-semibold tabular-nums"
        >
          {formatDuration(total)}
        </text>
        <text x="60" y="74" textAnchor="middle" className="fill-muted-foreground text-[9px]">
          {series === 'mine' ? 'your time' : 'agent time'}
        </text>
      </svg>
      <ul aria-label={name} className="min-w-0 flex-1 space-y-px text-sm">
        {slices.map((slice) => (
          <li key={slice.id}>
            <button
              type="button"
              aria-pressed={selected === slice.id}
              onClick={() => pick(slice.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-1.5 py-[3px] text-left hover:bg-hover',
                selected === slice.id && 'bg-selected'
              )}
            >
              <i className="size-2.5 shrink-0 rounded-xs" style={{ background: slice.colour }} />
              <span
                className={cn('min-w-0 flex-1 truncate', slice.muted && 'text-muted-foreground')}
              >
                {slice.name}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatDuration(slice.ms)} · {total > 0 ? Math.round((slice.ms / total) * 100) : 0}%
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** What is behind one topic: its cards, meeting cards too, with their time. */
export function TopicItems({
  topicId,
  name,
  items,
  series
}: {
  /** null: "No topic". */
  topicId: string | null
  name: string
  items: AnalyticsItem[]
  series: Series
}): React.JSX.Element {
  const msOf = (item: AnalyticsItem): number => (series === 'mine' ? item.ms : item.agentMs)
  const merged = new Map<string, { title: string; ms: number }>()
  for (const item of items) {
    if (item.topicId !== topicId || msOf(item) <= 0) continue
    // Time on no card comes per label and app; here the same app adds up.
    const id = item.cardId ?? `~${item.title}`
    const row = merged.get(id) ?? { title: item.title, ms: 0 }
    row.ms += msOf(item)
    merged.set(id, row)
  }
  const rows = [...merged.values()].sort((a, b) => b.ms - a.ms)
  return <ItemList heading={`${name}: what it went on`} rows={rows} />
}

/** What is behind one label: its cards, or for time on no card, the apps it was in. */
export function LabelItems({
  label,
  items,
  series
}: {
  label: AnalyticsKey
  items: AnalyticsItem[]
  series: Series
}): React.JSX.Element {
  const msOf = (item: AnalyticsItem): number => (series === 'mine' ? item.ms : item.agentMs)
  const rows = items
    .filter((item) => item.key === label && msOf(item) > 0)
    .sort((a, b) => msOf(b) - msOf(a))
  const shown = rows.slice(0, MAX_ITEMS)
  const rest = rows.slice(MAX_ITEMS)
  const heading =
    label === 'no-card'
      ? 'Not on a card, by app'
      : label === 'work-no-card'
        ? 'Work, not on a card, by app'
        : label === 'private'
          ? 'Private time'
          : `${keyName(label)}: what it went on`
  return (
    <section aria-label={heading} className="mt-3 border-t pt-2">
      <p className="mb-1 px-1.5 text-xs font-semibold text-muted-foreground">{heading}</p>
      {rows.length === 0 && (
        <p className="px-1.5 text-sm text-muted-foreground">Nothing in this range.</p>
      )}
      <ul className="space-y-px text-sm">
        {shown.map((item) => (
          <li
            key={`${item.cardId ?? ''}\n${item.title}`}
            className="flex items-center gap-2 px-1.5 py-[2px]"
          >
            <span className="min-w-0 flex-1 truncate">
              {item.title}
              {item.cardId === null && label === 'meeting' && (
                <span className="text-muted-foreground"> · calendar, no card</span>
              )}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDuration(msOf(item))}
            </span>
          </li>
        ))}
      </ul>
      {rest.length > 0 && (
        <p className="px-1.5 pt-0.5 text-xs text-muted-foreground">
          and {rest.length} more ({formatDuration(rest.reduce((sum, item) => sum + msOf(item), 0))})
        </p>
      )}
    </section>
  )
}

function ItemList({
  heading,
  rows
}: {
  heading: string
  rows: { title: string; ms: number }[]
}): React.JSX.Element {
  const shown = rows.slice(0, MAX_ITEMS)
  const rest = rows.slice(MAX_ITEMS)
  return (
    <section aria-label={heading} className="mt-3 border-t pt-2">
      <p className="mb-1 px-1.5 text-xs font-semibold text-muted-foreground">{heading}</p>
      {rows.length === 0 && (
        <p className="px-1.5 text-sm text-muted-foreground">Nothing in this range.</p>
      )}
      <ul className="space-y-px text-sm">
        {shown.map((row) => (
          <li key={row.title} className="flex items-center gap-2 px-1.5 py-[2px]">
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDuration(row.ms)}
            </span>
          </li>
        ))}
      </ul>
      {rest.length > 0 && (
        <p className="px-1.5 pt-0.5 text-xs text-muted-foreground">
          and {rest.length} more ({formatDuration(rest.reduce((sum, row) => sum + row.ms, 0))})
        </p>
      )}
    </section>
  )
}
