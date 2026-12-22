import {
  CARD_LABELS,
  LABEL_NAMES,
  boardDay,
  dayRange,
  type AnalyticsDay,
  type AnalyticsKey,
  type AnalyticsTime,
  type AnalyticsTopic,
  type TopicTime
} from '@shared/board'
import { formatDuration, taskColour } from '../board/boardModel'

/** Grey for time on no card: stronger than the ribbon's, so a thin slice still shows in dark mode. */
export const NO_CARD_COLOUR = 'color-mix(in srgb, var(--muted-foreground) 45%, transparent)'

/**
 * One colour per label that never changes, so a label looks the same in every
 * chart and on every visit. The first six are the Board's task colours.
 */
export const KEY_COLOURS: Record<AnalyticsKey, string> = {
  development: 'var(--t1)',
  'code-review': 'var(--t2)',
  meeting: 'var(--t4)',
  discussion: 'var(--t5)',
  support: 'var(--t6)',
  tooling: 'var(--t3)',
  planning: '#ca8a04',
  docs: '#a0522d',
  learning: '#65a30d',
  admin: '#6366f1',
  unlabelled: 'color-mix(in srgb, var(--muted-foreground) 80%, transparent)',
  private: 'color-mix(in srgb, var(--muted-foreground) 22%, transparent)',
  'work-no-card': 'color-mix(in srgb, var(--muted-foreground) 65%, transparent)',
  'no-card': NO_CARD_COLOUR
}

export function keyName(key: AnalyticsKey): string {
  if (key === 'no-card') return 'Not on a card'
  if (key === 'work-no-card') return 'Work, not on a card'
  if (key === 'unlabelled') return 'No label'
  if (key === 'private') return 'Private'
  return LABEL_NAMES[key]
}

/** Labels first, in the list's order, then the grey ones; the same in every stack and legend. */
const KEY_ORDER: AnalyticsKey[] = [
  ...CARD_LABELS,
  'unlabelled',
  'private',
  'work-no-card',
  'no-card'
]

export function byKeyOrder(times: AnalyticsTime[]): AnalyticsTime[] {
  return [...times].sort((a, b) => KEY_ORDER.indexOf(a.key) - KEY_ORDER.indexOf(b.key))
}

/** Is it a real label, not one of the grey buckets? */
export function isLabel(key: AnalyticsKey): boolean {
  return key !== 'no-card' && key !== 'work-no-card' && key !== 'unlabelled' && key !== 'private'
}

export type Series = 'mine' | 'agents'
/** What the share ring splits the time by. */
export type ShareBy = 'label' | 'topic'

/** One part of the share ring and its legend. */
export interface Slice {
  id: string
  name: string
  colour: string
  ms: number
  /** A grey bucket ("Not on a card", "No topic"), shown quieter. */
  muted: boolean
}

/** The slice id of time in no topic. */
export const NO_TOPIC = 'no-topic'

export function labelSlices(times: AnalyticsTime[]): Slice[] {
  return times.map((time) => ({
    id: time.key,
    name: keyName(time.key),
    colour: KEY_COLOURS[time.key],
    ms: time.ms,
    muted: time.key === 'no-card' || time.key === 'work-no-card' || time.key === 'unlabelled'
  }))
}

/** Each topic in its own colour; "No topic" is grey and always kept, so the rest isn't oversold. */
export function topicSlices(times: TopicTime[], topics: AnalyticsTopic[]): Slice[] {
  const byId = new Map(topics.map((topic) => [topic.id, topic]))
  const slices: Slice[] = []
  let none = 0
  for (const time of times) {
    const topic = time.topicId ? byId.get(time.topicId) : undefined
    if (!topic) none += time.ms
    else {
      slices.push({
        id: topic.id,
        name: topic.name,
        colour: taskColour(topic.colour),
        ms: time.ms,
        muted: false
      })
    }
  }
  if (none > 0) {
    slices.push({ id: NO_TOPIC, name: 'No topic', colour: NO_CARD_COLOUR, ms: none, muted: true })
  }
  return slices
}
export type RangeKind = 'week' | 'month'

export interface DayRangeView {
  from: string
  to: string
  /** e.g. "24 – 30 Nov 2026" or "November 2026". */
  name: string
}

function localDay(year: number, month: number, date: number): string {
  return boardDay(new Date(year, month, date, 12).getTime())
}

function parts(day: string): [number, number, number] {
  const [year, month, date] = day.split('-').map(Number)
  return [year, month - 1, date]
}

/** The Monday of the week `day` is in. */
export function mondayOf(day: string): string {
  const [year, month, date] = parts(day)
  const weekday = (new Date(year, month, date).getDay() + 6) % 7
  return localDay(year, month, date - weekday)
}

/**
 * The week (Monday to Sunday) or calendar month that holds `today`, moved by
 * `offset` weeks or months (-1: the one before).
 */
export function rangeFor(kind: RangeKind, offset: number, today: string): DayRangeView {
  if (kind === 'week') {
    const [year, month, date] = parts(mondayOf(today))
    const from = localDay(year, month, date + offset * 7)
    const to = localDay(year, month, date + offset * 7 + 6)
    return { from, to, name: weekName(from, to) }
  }
  const [year, month] = parts(today)
  const first = new Date(year, month + offset, 1)
  const from = localDay(first.getFullYear(), first.getMonth(), 1)
  const to = localDay(first.getFullYear(), first.getMonth() + 1, 0)
  const name = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  return { from, to, name }
}

function weekName(from: string, to: string): string {
  const start = new Date(dayRange(from).start)
  const end = new Date(dayRange(to).start)
  const endName = end.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
  const startName = start.toLocaleDateString(
    'en-GB',
    start.getMonth() === end.getMonth() ? { day: 'numeric' } : { day: 'numeric', month: 'short' }
  )
  return `${startName} – ${endName}`
}

/** The year grid: 53 whole weeks, Monday first, ending with the week of `today`. */
export function yearRange(today: string): { from: string; to: string } {
  const [year, month, date] = parts(mondayOf(today))
  return { from: localDay(year, month, date - 52 * 7), to: today }
}

// Made once: a new formatter for each date is slow enough to feel in a long list.
const SHORT_DAY = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short'
})

/** e.g. "Thu 27 Nov". */
export function shortDayName(day: string): string {
  return SHORT_DAY.format(new Date(dayRange(day).start))
}

export function seriesOf(day: AnalyticsDay, series: Series): AnalyticsTime[] {
  return series === 'mine' ? day.mine : day.agents
}

export function totalOf(times: AnalyticsTime[]): number {
  return times.reduce((sum, time) => sum + time.ms, 0)
}

/** The day's biggest real label; null when all its time is grey. */
export function mainLabel(day: AnalyticsDay): AnalyticsKey | null {
  return day.mine.find((time) => isLabel(time.key))?.key ?? null
}

const HOUR = 60 * 60_000

/** The top of the bar chart's scale: whole hours, with a line every 1, 2 or 4 hours. */
export function hourScale(maxMs: number): { top: number; step: number } {
  const hours = Math.max(1, Math.ceil(maxMs / HOUR))
  const step = hours <= 4 ? 1 : hours <= 10 ? 2 : 4
  return { top: Math.ceil(hours / step) * step * HOUR, step: step * HOUR }
}

/** How dark a square in the year grid is: 0 (nothing) to 4 (six hours or more). */
export function activityLevel(ms: number): number {
  if (ms <= 0) return 0
  if (ms < 2 * HOUR) return 1
  if (ms < 4 * HOUR) return 2
  if (ms < 6 * HOUR) return 3
  return 4
}

/** e.g. "$6.45", "$0.07". */
export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`
}

/** What a square says about its day, for its tooltip and for screen readers. */
export function daySummary(day: AnalyticsDay): string {
  if (day.activeMs === 0) return `${shortDayName(day.day)}: nothing tracked`
  const label = mainLabel(day)
  return `${shortDayName(day.day)}: ${formatDuration(day.activeMs)}, ${
    label ? `main label ${keyName(label)}` : 'not on a card'
  }`
}
