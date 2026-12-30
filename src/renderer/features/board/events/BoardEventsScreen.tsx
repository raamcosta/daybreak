import { memo, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Pause, Play, Search } from 'lucide-react'
import type {
  BoardApi,
  BoardEvent,
  BoardThinking,
  InspectTrailEntry,
  ReasonerRun,
  ThinkingCard
} from '@shared/board'
import { placeName } from '@shared/board'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import { formatDuration } from '../boardModel'
import { LabelChip } from '../parts'
import { ClaudeUse } from './ClaudeUse'
import {
  SOURCE_NAMES,
  inputOf,
  sourceCounts,
  summarize,
  visibleEvents,
  type EventInput,
  type InspectState
} from './eventsModel'
import { useBoardEvents } from './useBoardEvents'

/** Rows shown at once; the rest are there to search and filter. */
const SHOWN = 400

/**
 * Board events: every event the inputs stored, as it comes in, and what the
 * Board thinks I'm doing now. For seeing why the board decides what it does.
 */
export function BoardEventsScreen({ api }: { api: BoardApi }): React.JSX.Element {
  const { state, error } = useBoardEvents(api)
  // While paused the lists stay as they were; the thinking panel stays live.
  const [frozen, setFrozen] = useState<InspectState | null>(null)
  const [tab, setTab] = useState<'events' | 'decisions' | 'claude'>('events')

  useEffect(() => {
    document.title = 'Board events'
  }, [])

  if (error) {
    return (
      <p role="alert" className="p-4 text-sm text-error">
        {error}
      </p>
    )
  }
  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>

  const shown = frozen ?? state
  const waiting = frozen ? state.events.length - frozen.events.length : 0

  return (
    <section aria-label="Board events" className="flex h-full flex-col bg-background text-sm">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <h1 className="text-sm font-semibold">Board events</h1>
        {frozen ? (
          <Badge variant="warning">Paused{waiting > 0 ? ` · ${waiting} new` : ''}</Badge>
        ) : (
          <Badge variant="success">Live</Badge>
        )}
        <div className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          onClick={() => setFrozen(frozen ? null : state)}
          aria-label={frozen ? 'Follow new events' : 'Stop the list moving'}
        >
          {frozen ? <Play /> : <Pause />}
          {frozen ? 'Resume' : 'Pause'}
        </Button>
      </header>
      <ThinkingPanel thinking={state.thinking} reasoner={state.reasoner} />
      <div role="tablist" className="flex gap-1 border-b px-3 pt-2">
        <TabButton selected={tab === 'events'} onClick={() => setTab('events')}>
          Events {shown.events.length}
        </TabButton>
        <TabButton selected={tab === 'decisions'} onClick={() => setTab('decisions')}>
          Decisions {shown.trail.length}
        </TabButton>
        <TabButton selected={tab === 'claude'} onClick={() => setTab('claude')}>
          AI use
        </TabButton>
      </div>
      {tab === 'events' && <EventList events={shown.events} />}
      {tab === 'decisions' && <DecisionList trail={shown.trail} />}
      {tab === 'claude' && <ClaudeUse api={api} />}
    </section>
  )
}

function TabButton({
  selected,
  onClick,
  children
}: {
  selected: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        '-mb-px border-b-2 px-2 pb-1.5 text-xs font-medium',
        selected ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'
      )}
    >
      {children}
    </button>
  )
}

// ---------- What the Board thinks now ----------

function ThinkingPanel({
  thinking,
  reasoner
}: {
  thinking: BoardThinking | null
  reasoner: ReasonerRun | null
}): React.JSX.Element {
  // Here and not in the screen, so the long lists don't draw again every second.
  const now = useSecondTick()
  if (!thinking) {
    return (
      <div
        aria-label="What the Board thinks now"
        className="border-b px-3 py-2 text-xs text-muted-foreground"
      >
        The engine isn&apos;t running (the Board is off, paused or starting).
      </div>
    )
  }
  const { span, observation, pending, focus, focused, session, activity } = thinking
  const context = observation?.context
  return (
    <div
      aria-label="What the Board thinks now"
      className="max-h-[45%] shrink-0 overflow-y-auto border-b bg-muted/40 px-3 py-2 text-xs"
    >
      <h2 className="mb-1 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
        What the Board thinks now
      </h2>
      <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-1">
        <Row label="You are">
          {activity.state === 'active' ? 'at the Mac' : activity.state}
          {activity.state !== 'active' && ` for ${formatDuration(now - activity.since)}`}
        </Row>
        <Row label="On">
          {span ? (
            <>
              {span.label} <Muted>for {formatDuration(now - span.start)}</Muted>
            </>
          ) : (
            <Muted>nothing yet</Muted>
          )}
        </Row>
        <Row label="Its card">
          {span?.card ? (
            <CardName card={span.card} />
          ) : (
            <Muted>none: this time is not linked</Muted>
          )}
        </Row>
        {pending && (
          <Row label="Switching to">
            {pending.label}{' '}
            <Muted>
              counts as its own time{' '}
              {pending.foldsAt > now ? `in ${seconds(pending.foldsAt - now)}` : 'now'}
            </Muted>
          </Row>
        )}
        <Row label="Focused">{focused ? <CardName card={focused} /> : <Muted>empty</Muted>}</Row>
        <Row label="Focus next">
          <FocusLine focus={focus} focused={focused} now={now} />
        </Row>
        {context?.app && (
          <Row label="App">
            {context.app.name} <Muted>{context.app.bundleId}</Muted>
          </Row>
        )}
        {context?.windowTitle && <Row label="Window">{context.windowTitle}</Row>}
        {context?.herdr && (
          <Row label="herdr">
            {context.herdr.workspace} › {context.herdr.tab} › {context.herdr.pane}
          </Row>
        )}
        {context?.chrome && (
          <Row label="Chrome tab">
            {context.chrome.title || <Muted>no title</Muted>} <Muted>{context.chrome.url}</Muted>
          </Row>
        )}
        {context?.repo && (
          <Row label="Repo">
            {context.repo.path} <Muted>@</Muted> {context.repo.branch}
          </Row>
        )}
        {observation?.kind === 'private' && <Row label="Private">Only the time is kept</Row>}
        {observation && (
          <Row label="Keys">
            <KeyList
              keys={observation.matchKeys}
              join={observation.joinKeys}
              empty="none, so no card can be found or made"
            />
          </Row>
        )}
        {observation?.titleHint && <Row label="New card name">{observation.titleHint}</Row>}
        {session && (
          <Row label="Claude session">
            <div className="space-y-0.5">
              <div>
                {session.title ?? <Muted>no title</Muted>} <Muted>{session.cwd ?? ''}</Muted>
              </div>
              {session.repos.map((repo) => (
                <div key={repo.repoPath} className="text-muted-foreground">
                  {repo.repoPath} @ {repo.branch ?? '?'} · {repo.edits} edits, {repo.touches} other
                </div>
              ))}
              {session.prompts.map((prompt, index) => (
                <div key={index} className="truncate" title={prompt}>
                  “{prompt}”
                </div>
              ))}
            </div>
          </Row>
        )}
        <Row label="AI">
          {reasoner ? (
            <>
              {reasoner.ok ? 'last ran' : 'failed'} {formatDuration(now - reasoner.at)} ago
              <Muted>
                {' '}
                · {reasoner.applied} of {reasoner.proposed} changes applied
                {reasoner.message ? ` · ${reasoner.message}` : ''}
              </Muted>
            </>
          ) : (
            <Muted>has not run yet</Muted>
          )}
        </Row>
      </dl>
    </div>
  )
}

function FocusLine({
  focus,
  focused,
  now
}: {
  focus: BoardThinking['focus']
  focused: ThinkingCard | null
  now: number
}): React.JSX.Element {
  if (!focus) return <Muted>nothing: away, paused or no span</Muted>
  const name = focus.card ? <CardName card={focus.card} /> : 'this time (no card)'
  if (focus.settled) {
    if (focus.card && focused?.id === focus.card.id) return <>{name} is Focused</>
    return (
      <>
        decided for {name} <Muted>(it stays where it is, e.g. done or placed by you)</Muted>
      </>
    )
  }
  if (focus.dueAt === null) return <>{name}</>
  const left = focus.dueAt - now
  const what = focus.card ? 'takes Focused' : 'empties Focused'
  return (
    <>
      {name} {what} {left > 0 ? `in ${seconds(left)}` : 'now'}{' '}
      <Muted>(on it since {clock(focus.since)})</Muted>
    </>
  )
}

function CardName({ card }: { card: ThinkingCard }): React.JSX.Element {
  return (
    <>
      {card.title} <Muted>· {placeName(card.column, card.lane)}</Muted>
    </>
  )
}

function KeyList({
  keys,
  join,
  empty
}: {
  keys: string[]
  join: string[]
  empty: string
}): React.JSX.Element {
  if (keys.length === 0) return <Muted>{empty}</Muted>
  return (
    <div className="flex flex-wrap gap-1">
      {keys.map((key) => (
        <code
          key={key}
          title={join.includes(key) ? 'Can make or join a card' : 'Can only find a card'}
          className={cn(
            'rounded px-1 font-mono text-2xs',
            join.includes(key) ? 'bg-info-tint text-info' : 'bg-muted text-muted-foreground'
          )}
        >
          {key}
        </code>
      ))}
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function Muted({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="text-muted-foreground">{children}</span>
}

// ---------- The event stream ----------

function EventList({ events }: { events: BoardEvent[] }): React.JSX.Element {
  const [sources, setSources] = useState<ReadonlySet<EventInput>>(new Set())
  const [search, setSearch] = useState('')
  const counts = useMemo(() => sourceCounts(events), [events])
  const visible = useMemo(() => visibleEvents(events, sources, search), [events, sources, search])

  const toggle = (source: EventInput): void => {
    const next = new Set(sources)
    if (next.has(source)) next.delete(source)
    else next.add(source)
    setSources(next)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 px-3 py-2">
        {counts.map(({ source, count }) => (
          <button
            key={source}
            type="button"
            aria-pressed={sources.has(source)}
            onClick={() => toggle(source)}
            className={cn(
              'rounded-full border px-2 py-px text-2xs',
              sources.has(source)
                ? 'border-primary bg-primary text-primary-foreground'
                : 'text-muted-foreground'
            )}
          >
            {SOURCE_NAMES[source]} {count}
          </button>
        ))}
        <div className="relative ml-auto w-44">
          <Search className="absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search events"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="h-7 pl-6 text-xs"
          />
        </div>
      </div>
      <ol aria-label="Events" className="min-h-0 flex-1 overflow-y-auto">
        {visible.slice(0, SHOWN).map((event) => (
          <EventRow key={event.id} event={event} />
        ))}
        {visible.length === 0 && (
          <li className="px-3 py-4 text-xs text-muted-foreground">No events match.</li>
        )}
      </ol>
    </div>
  )
}

const EventRow = memo(function EventRow({ event }: { event: BoardEvent }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li className="border-b border-border/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs hover:bg-muted/50"
      >
        <Chevron className="size-3 shrink-0 self-center text-muted-foreground" />
        <time className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {clock(event.ts)}
        </time>
        <span className="w-16 shrink-0 truncate text-2xs font-medium">
          {SOURCE_NAMES[inputOf(event)]}
        </span>
        <span className="w-24 shrink-0 truncate font-mono text-2xs text-muted-foreground">
          {event.kind}
        </span>
        <span className="min-w-0 flex-1 truncate">{summarize(event)}</span>
      </button>
      {open && (
        <div className="space-y-1 px-8 pb-2 text-2xs">
          <KeyList keys={event.keys} join={[]} empty="no link keys" />
          <pre className="max-h-80 overflow-auto rounded bg-muted p-2 font-mono whitespace-pre-wrap">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
          <div className="text-muted-foreground">id {event.id}</div>
        </div>
      )}
    </li>
  )
})

// ---------- Decisions: the cards' trail ----------

const ACTOR_NAMES: Record<InspectTrailEntry['actor'], string> = {
  event: 'Input',
  rules: 'Rules',
  claude: 'AI',
  you: 'You'
}

function DecisionList({ trail }: { trail: InspectTrailEntry[] }): React.JSX.Element {
  const newest = [...trail].reverse().slice(0, SHOWN)
  return (
    <ol aria-label="Decisions" className="min-h-0 flex-1 overflow-y-auto">
      {newest.map((entry, index) => (
        <li
          key={`${entry.ts}-${index}`}
          className="flex items-baseline gap-2 border-b border-border/60 px-3 py-1 text-xs"
        >
          <time className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {clock(entry.ts)}
          </time>
          <Badge
            variant={
              entry.actor === 'claude' ? 'info' : entry.actor === 'you' ? 'success' : 'secondary'
            }
          >
            {ACTOR_NAMES[entry.actor]}
          </Badge>
          <span className="min-w-0 flex-1">
            <span className="font-medium">{entry.cardTitle}</span>{' '}
            {entry.cardLabel && (
              <>
                <LabelChip label={entry.cardLabel} />{' '}
              </>
            )}
            <span className="text-muted-foreground">{entry.text}</span>
          </span>
        </li>
      ))}
      {newest.length === 0 && (
        <li className="px-3 py-4 text-xs text-muted-foreground">No decisions yet.</li>
      )}
    </ol>
  )
}

// ---------- Time ----------

function useSecondTick(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

// Made once: a new formatter for each date is slow enough to feel in a long list.
const CLOCK = new Intl.DateTimeFormat([], {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
})

function clock(ms: number): string {
  return CLOCK.format(new Date(ms))
}

function seconds(ms: number): string {
  const total = Math.ceil(ms / 1000)
  return total < 120 ? `${total} s` : formatDuration(ms)
}
