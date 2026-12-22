import { ChevronRight, Code2, Pause, Play } from 'lucide-react'
import { useState } from 'react'
import type { BoardSnapshot, CollectorStatus } from '@shared/board'
import { useNavigate } from '@renderer/app/navigation'
import { cn } from '@renderer/lib/utils'
import {
  UNLINKED_COLOUR,
  appSlices,
  cardTime,
  dayTotals,
  formatAgo,
  formatClock,
  formatDuration,
  formatMinutes,
  labelTimes,
  taskColour
} from './boardModel'
import { attempt } from './boardActions'
import { useBoardNow, useBoardSnapshot } from './useBoardSnapshot'
import { useViewedBoard } from './useBoardView'

/** The Board's sidebar: what I'm on now, and my day by task and by app. */
export function BoardSidebar(): React.JSX.Element | null {
  const { snapshot, now, past } = useViewedBoard()
  if (!snapshot || snapshot.health.state !== 'ok') return null
  return (
    // The scroll area grows to fit its content; this keeps long titles cut short instead.
    <div className="px-2.5 py-3 [contain:inline-size]">
      {!past && <NowSection snapshot={snapshot} now={now} />}
      <TasksSection snapshot={snapshot} now={now} />
      <LabelsSection snapshot={snapshot} now={now} />
      <AppsSection snapshot={snapshot} now={now} />
    </div>
  )
}

function Label({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <h2 className="flex justify-between px-1.5 pb-1.5 text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
      {children}
    </h2>
  )
}

/** Whether it is tracking now; a click pauses it, or resumes it when paused. */
function TrackingState({ snapshot }: { snapshot: BoardSnapshot }): React.JSX.Element {
  const { api } = useBoardSnapshot()
  const paused = snapshot.settings.paused
  const state = paused ? 'paused' : snapshot.activity.state
  const text = { active: 'Tracking', away: 'Away', paused: 'Paused' }[state]
  const action = paused ? 'Resume tracking' : 'Pause tracking'
  return (
    <button
      type="button"
      aria-label={action}
      title={action}
      className={cn(
        'group -my-0.5 flex items-center gap-[5px] rounded-sm px-1 py-0.5 text-xs font-medium normal-case outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring',
        state === 'active' ? 'text-success' : state === 'paused' ? 'text-warning' : ''
      )}
      onClick={() =>
        void attempt(
          paused ? 'Could not resume tracking' : 'Could not pause tracking',
          paused ? api.resume : api.pause
        )
      }
    >
      <span
        aria-hidden
        className={cn(
          'size-[7px] rounded-full bg-current',
          // In steps: this runs all day, and a smooth pulse redraws the window on every frame.
          state === 'active' && 'animate-pulse [animation-timing-function:steps(6)]'
        )}
      />
      {text}
      {paused ? (
        <Play aria-hidden className="size-3" />
      ) : (
        <Pause
          aria-hidden
          className="size-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      )}
    </button>
  )
}

function NowSection({
  snapshot,
  now
}: {
  snapshot: BoardSnapshot
  now: number
}): React.JSX.Element {
  const current = snapshot.now
  const card = current?.cardId
    ? snapshot.cards.find((each) => each.id === current.cardId)
    : undefined
  const context = current?.context
  const meta = [context?.repo?.branch, context?.windowTitle ?? context?.chrome?.title]
    .filter(Boolean)
    .join(' · ')
  const cardMs = card ? cardTime(snapshot, card.id, now) : 0
  const stretch = current ? now - current.since : 0

  return (
    <section aria-label="Now" className="mb-[18px]">
      <Label>
        <span>Now</span>
        <TrackingState snapshot={snapshot} />
      </Label>
      <div className="rounded-[10px] border bg-card px-3 py-2.5 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        {current ? (
          <>
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Code2 className="size-3 shrink-0" />
              <span className="truncate">
                {context?.app?.name ?? current.label}
                {context?.repo ? ` · ${repoName(context.repo.path)}` : ''}
              </span>
            </p>
            <p className="mt-1 mb-0.5 text-base font-semibold">
              {card?.title ?? (current.kind === 'private' ? 'Private' : 'Not linked to a task yet')}
            </p>
            {meta && <p className="truncate font-mono text-2xs text-muted-foreground">{meta}</p>}
            <p className="mt-1 text-xs text-muted-foreground">
              For {formatMinutes(stretch)}, since {formatClock(current.since)}
            </p>
            {card && cardMs > 0 && (
              <div
                className="mt-2 h-[3px] overflow-hidden rounded-xs bg-muted"
                title={`This stretch is ${formatDuration(stretch)} of ${formatDuration(cardMs)} on this task today`}
              >
                <i
                  className="block h-full"
                  style={{
                    width: `${Math.min(100, (stretch / cardMs) * 100)}%`,
                    background: taskColour(card.colour)
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            {snapshot.settings.paused
              ? 'Tracking is paused.'
              : snapshot.activity.state === 'away'
                ? `Away since ${formatClock(snapshot.activity.since)}.`
                : 'Nothing tracked right now.'}
          </p>
        )}
      </div>
    </section>
  )
}

function TasksSection({
  snapshot,
  now
}: {
  snapshot: BoardSnapshot
  now: number
}): React.JSX.Element {
  const cards = new Map(snapshot.cards.map((card) => [card.id, card]))
  const totals = dayTotals(snapshot, now)
  const rows = snapshot.timeByCard
    .filter((entry) => entry.cardId === null || cards.has(entry.cardId))
    .map((entry) => ({
      cardId: entry.cardId,
      card: entry.cardId ? cards.get(entry.cardId) : undefined,
      ms: cardTime(snapshot, entry.cardId, now)
    }))
    .filter((row) => row.ms > 0)
    .sort((a, b) => (a.cardId === null ? 1 : b.cardId === null ? -1 : b.ms - a.ms))

  return (
    <section aria-label="Time by task" className="mb-[18px]">
      <Label>
        <span>Time by task</span>
        {totals.since !== null && (
          <span className="font-normal tracking-normal normal-case">
            since {formatClock(totals.since)}
          </span>
        )}
      </Label>
      {rows.length === 0 && (
        <p className="px-1.5 text-xs text-muted-foreground">No time on tasks yet today.</p>
      )}
      {rows.map((row) => (
        <div
          key={row.cardId ?? 'none'}
          className="flex items-center gap-2 rounded-md px-1.5 py-[5px] hover:bg-hover"
        >
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-xs"
            style={{ background: row.card ? taskColour(row.card.colour) : UNLINKED_COLOUR }}
          />
          <span className={cn('min-w-0 flex-1 truncate', !row.card && 'text-muted-foreground')}>
            {row.card?.title ?? 'Not linked to a task'}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatDuration(row.ms)}
          </span>
        </div>
      ))}
      <p className="mt-1 flex justify-between border-t px-1.5 pt-1.5 text-xs text-muted-foreground">
        <span>Active {formatDuration(totals.active)}</span>
        <span>Away {formatDuration(totals.away)}</span>
      </p>
    </section>
  )
}

function LabelsSection({
  snapshot,
  now
}: {
  snapshot: BoardSnapshot
  now: number
}): React.JSX.Element | null {
  const rows = labelTimes(snapshot, now)
  if (rows.length === 0) return null
  return (
    <section aria-label="Time by label" className="mb-[18px]">
      <Label>
        <span>Time by label</span>
      </Label>
      {rows.map((row) => (
        <div key={row.key} className="flex items-center gap-2 rounded-md px-1.5 py-[3px]">
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              (row.key === 'no-card' || row.key === 'work-no-card' || row.key === 'unlabelled') &&
                'text-muted-foreground'
            )}
          >
            {row.name}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatDuration(row.ms)}
          </span>
        </div>
      ))}
    </section>
  )
}

function AppsSection({
  snapshot,
  now
}: {
  snapshot: BoardSnapshot
  now: number
}): React.JSX.Element | null {
  const slices = appSlices(snapshot, now)
  if (slices.length === 0) return null
  return (
    <section aria-label="Time by app" className="mb-[18px]">
      <Label>
        <span>Apps</span>
      </Label>
      <div aria-hidden className="mx-1.5 mt-1 mb-2 flex h-1.5 gap-px overflow-hidden rounded-[3px]">
        {slices.map((slice) => (
          <i key={slice.name} style={{ flex: slice.ms, background: slice.colour }} />
        ))}
      </div>
      <ul className="grid grid-cols-2 gap-x-2 gap-y-0.5 px-1.5 text-xs text-muted-foreground">
        {slices.map((slice) => (
          <li key={slice.name} className="flex min-w-0 items-center gap-[5px]">
            <i
              aria-hidden
              className="size-[7px] shrink-0 rounded-full"
              style={{ background: slice.colour }}
            />
            <span className="truncate">
              {slice.name} {formatDuration(slice.ms)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The inputs and their state, at the bottom of the sidebar. Folded to one
 * line by default: most of the time they just work.
 */
export function BoardSidebarFooter(): React.JSX.Element | null {
  const { snapshot } = useBoardSnapshot()
  const now = useBoardNow()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  if (!snapshot || snapshot.health.state !== 'ok') return null
  const live = snapshot.collectors.filter((input) => input.state === 'live')
  const off = snapshot.collectors.filter((input) => input.state === 'off')
  const others = snapshot.collectors.filter(
    (input) => input.state !== 'live' && input.state !== 'off'
  )
  const counts = new Map<CollectorStatus['state'], number>()
  for (const input of snapshot.collectors)
    counts.set(input.state, (counts.get(input.state) ?? 0) + 1)
  // Live and checked-now-and-then inputs both work; only the rest need a word each.
  const working = (counts.get('live') ?? 0) + (counts.get('polling') ?? 0)
  const worst =
    (['error', 'needs-setup', 'off'] as const).find((state) => counts.has(state)) ??
    (working > 0 ? 'live' : undefined)
  const summary = [
    working > 0 ? `${working} working` : null,
    ...(['off', 'needs-setup', 'error'] as const).map((state) =>
      counts.has(state) ? `${counts.get(state)} ${SUMMARY_NAMES[state]}` : null
    )
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <section
      aria-label="Inputs"
      className="flex flex-col gap-1 border-b px-3.5 py-2 text-xs text-muted-foreground"
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight aria-hidden className={cn('size-3 shrink-0', open && 'rotate-90')} />
        <span className="font-medium">Inputs</span>
        {worst && (
          <span
            aria-hidden
            className={cn('size-1.5 shrink-0 rounded-full bg-current', DOTS[worst])}
          />
        )}
        <span className="ml-auto min-w-0 truncate">{summary}</span>
      </button>
      {open && live.length > 0 && (
        <InputRow
          dot="text-success"
          name={live.map((input) => input.label).join(', ')}
          state="live"
        />
      )}
      {open &&
        others.map((input) => (
          <InputRow
            key={input.id}
            dot={DOTS[input.state]}
            name={input.label}
            state={inputState(input, now)}
            title={input.message ?? undefined}
            onClick={input.state === 'needs-setup' ? () => navigate({ id: 'settings' }) : undefined}
          />
        ))}
      {open && off.length > 0 && (
        <InputRow
          dot="text-input"
          name={off.map((input) => input.label).join(', ')}
          state="off"
          title={
            off
              .map((input) => input.message)
              .filter(Boolean)
              .join('\n') || undefined
          }
        />
      )}
    </section>
  )
}

const DOTS: Record<CollectorStatus['state'], string> = {
  live: 'text-success',
  polling: 'text-warning',
  off: 'text-input',
  error: 'text-error',
  'needs-setup': 'text-info'
}

const SUMMARY_NAMES: Record<'off' | 'needs-setup' | 'error', string> = {
  off: 'off',
  'needs-setup': 'needs setup',
  error: 'error'
}

function inputState(input: CollectorStatus, now: number): string {
  switch (input.state) {
    case 'polling':
      if (input.message?.startsWith('Waits')) return 'waits until you are back'
      if (input.message?.startsWith('Waiting for')) return 'waiting for it to check in'
      return input.lastPollAt ? `checked ${formatAgo(input.lastPollAt, now)}` : 'not checked yet'
    case 'needs-setup':
      return 'needs setup'
    case 'error':
      return 'error'
    default:
      return input.state
  }
}

function InputRow({
  dot,
  name,
  state,
  title,
  onClick
}: {
  dot: string
  name: string
  state: string
  title?: string
  onClick?: () => void
}): React.JSX.Element {
  const content = (
    <>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full bg-current', dot)} />
      <span className="min-w-0 truncate">{name}</span>
      <em
        className={cn(
          'ml-auto shrink-0 not-italic',
          state === 'error' && 'text-error',
          state === 'needs setup' && 'text-info'
        )}
      >
        {state}
      </em>
    </>
  )
  if (onClick) {
    return (
      <button
        type="button"
        title={title ? `${title}. Open Settings.` : 'Open Settings'}
        className="flex items-center gap-1.5 rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onClick}
      >
        {content}
      </button>
    )
  }
  return (
    <p title={title} className="flex items-center gap-1.5">
      {content}
    </p>
  )
}

function repoName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path
}
