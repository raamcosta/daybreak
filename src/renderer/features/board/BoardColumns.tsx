import { Fragment, useCallback, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, MessageSquareQuote, Pin, Sparkles } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import {
  COLUMN_NAMES,
  LANE_NAMES,
  LANES,
  placeName,
  type BoardSnapshot,
  type Card,
  type Lane
} from '@shared/board'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import { useAddTaskRequests } from './addTask'
import {
  PLACES,
  askQuote,
  cardBarColour,
  cardTime,
  formatClock,
  formatDuration,
  formatMinutes,
  herdrTab,
  latestTrail,
  chipLabel,
  chipRows,
  linkViews,
  openAgentSpan,
  samePlace,
  type Place
} from './boardModel'
import { linkIcon } from './boardActions'
import { Chip, LabelChip, Spinner, TopicChip } from './parts'
import { useBoardCollapsed } from './useCollapsed'

/** The type of the data a dragged card carries. */
export const CARD_DRAG_TYPE = 'application/x-daybreak-card'

export interface BoardColumnsProps {
  snapshot: BoardSnapshot
  now: number
  selectedId: string | undefined
  onSelect: (cardId: string) => void
  onMove: (card: Card, place: Place) => void
  /** Drops the card in the place, just before `beforeId` (last when null). */
  onPlace: (card: Card, place: Place, beforeId: string | null) => void
  onKeep: (card: Card) => void
  onNotMine: (card: Card) => void
  /** An ask I already did: done, and mine after all. */
  onAlreadyDone: (card: Card) => void
  /** Puts the card last in its column or lane. */
  onSendToBottom: (card: Card) => void
  /** Puts the card in a topic, or out of any (null). */
  onSetTopic: (card: Card, topicId: string | null) => void
  /** Opens the card's details to name a new topic for it. */
  onNewTopic: (card: Card) => void
  /** Shows only the cards of this topic. */
  onShowTopic: (topicId: string) => void
  onAdd: (title: string) => Promise<boolean>
  /** A past day: cards can be looked at, not moved or changed. */
  readOnly?: boolean
}

const LANE_STYLES: Record<Lane, { box: string; head: string }> = {
  focused: { box: 'bg-info-tint', head: 'text-info' },
  agents: { box: 'bg-agent-tint', head: 'text-agent' },
  waiting_me: { box: 'bg-warning-tint', head: 'text-warning' },
  waiting_others: { box: 'bg-muted', head: 'text-muted-foreground' },
  ongoing: { box: 'bg-success-tint', head: 'text-success' },
  parked: { box: 'border border-dashed bg-transparent', head: 'text-muted-foreground' }
}

const LANE_HINTS: Partial<Record<Lane, string>> = {
  agents: 'from herdr',
  ongoing: 'never really ends',
  parked: 'until something changes'
}

/** Width of a collapsed column; the open ones share the rest by their usual weights. */
const COLLAPSED_WIDTH = '2.5rem'
// minmax(0, …): a plain fr never shrinks below its widest content, which made the board scroll sideways.
const COLUMN_WEIGHTS = {
  today: 'minmax(0, 1fr)',
  in_progress: 'minmax(0, 1.55fr)',
  done: 'minmax(0, 1fr)'
} as const

interface Collapse {
  collapsed: boolean
  onToggle: () => void
}

/**
 * Today, In progress (four lanes) and Done. Cards can be dragged between them.
 * Each column and lane can be collapsed, to focus on the rest.
 */
export function BoardColumns(props: BoardColumnsProps): React.JSX.Element {
  const { snapshot } = props
  const inColumn = (column: Card['column']): Card[] =>
    snapshot.cards.filter((card) => card.column === column)
  const inProgress = inColumn('in_progress')
  const [adding, setAdding] = useState(false)
  const { isCollapsed, toggle } = useBoardCollapsed()
  const collapse = (part: string): Collapse => ({
    collapsed: isCollapsed(part),
    onToggle: () => toggle(part)
  })
  // A new task goes into Today, so Today has to be open to type it.
  const { readOnly } = props
  useAddTaskRequests(
    useCallback(() => {
      if (readOnly) return
      setAdding(true)
      if (isCollapsed('today')) toggle('today')
    }, [isCollapsed, toggle, readOnly])
  )
  const columns = (['today', 'in_progress', 'done'] as const)
    .map((column) => (isCollapsed(column) ? COLLAPSED_WIDTH : COLUMN_WEIGHTS[column]))
    .join(' ')

  return (
    <div
      className="grid min-h-0 min-w-0 flex-1 gap-3 overflow-x-hidden overflow-y-auto bg-surface px-4 py-3.5"
      style={{ gridTemplateColumns: columns }}
    >
      <BoardColumn
        title={COLUMN_NAMES.today}
        hint="from journal goals and new asks"
        count={inColumn('today').length}
        place={{ column: 'today', lane: null }}
        cards={inColumn('today')}
        {...collapse('today')}
        {...props}
      >
        {adding && !readOnly && (
          <AddTaskField
            onCancel={() => setAdding(false)}
            onAdd={async (title) => {
              if (await props.onAdd(title)) setAdding(false)
            }}
          />
        )}
      </BoardColumn>
      {isCollapsed('in_progress') ? (
        <CollapsedColumn
          title={COLUMN_NAMES.in_progress}
          count={inProgress.length}
          onToggle={() => toggle('in_progress')}
        />
      ) : (
        <section aria-label={COLUMN_NAMES.in_progress} className="flex min-h-0 flex-col">
          <ColumnHead
            title={COLUMN_NAMES.in_progress}
            count={inProgress.length}
            onToggle={() => toggle('in_progress')}
          />
          <div className="flex flex-col gap-2">
            {LANES.map((lane) => (
              <LaneView
                key={lane}
                lane={lane}
                cards={inProgress.filter((card) => card.lane === lane)}
                {...collapse(`lane:${lane}`)}
                {...props}
              />
            ))}
          </div>
        </section>
      )}
      <BoardColumn
        title={COLUMN_NAMES.done}
        hint="today"
        count={inColumn('done').length}
        place={{ column: 'done', lane: null }}
        cards={inColumn('done')}
        {...collapse('done')}
        {...props}
      />
    </div>
  )
}

function BoardColumn({
  title,
  hint,
  count,
  place,
  cards,
  collapsed,
  onToggle,
  children,
  ...props
}: BoardColumnsProps &
  Collapse & {
    title: string
    hint: string
    count: number
    place: Place
    cards: Card[]
    children?: ReactNode
  }): React.JSX.Element {
  const drop = useDropTarget(props, place, cards)
  if (collapsed) return <CollapsedColumn title={title} count={count} onToggle={onToggle} />
  return (
    <section aria-label={title} className="flex min-h-0 flex-col">
      <ColumnHead title={title} count={count} hint={hint} onToggle={onToggle} />
      <div
        {...drop.handlers}
        className={cn(
          '-m-1 flex min-h-24 flex-1 flex-col gap-2 rounded-xl p-1 transition-colors',
          drop.over && 'bg-info-tint ring-2 ring-info/40'
        )}
      >
        {children}
        <CardList cards={cards} drop={drop} lineClassName="-my-[5px]" {...props} />
      </div>
    </section>
  )
}

/** A column folded to a narrow strip: its count and name; a click opens it again. */
function CollapsedColumn({
  title,
  count,
  onToggle
}: {
  title: string
  count: number
  onToggle: () => void
}): React.JSX.Element {
  return (
    <section aria-label={title} className="flex min-h-0 flex-col">
      <button
        type="button"
        aria-label={`Expand ${title}`}
        aria-expanded={false}
        title={`Expand ${title}`}
        onClick={onToggle}
        className="flex flex-1 flex-col items-center gap-2 rounded-xl py-1 text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight className="size-4 shrink-0" />
        <span className="text-sm font-medium">{count}</span>
        <span className="text-base font-semibold text-foreground [writing-mode:vertical-rl]">
          {title}
        </span>
      </button>
    </section>
  )
}

function ColumnHead({
  title,
  count,
  hint,
  onToggle
}: {
  title: string
  count: number
  hint?: string
  onToggle: () => void
}): React.JSX.Element {
  return (
    <h2 className="pb-2 text-base font-semibold">
      <button
        type="button"
        aria-label={`Collapse ${title}`}
        aria-expanded
        title={`Collapse ${title}`}
        onClick={onToggle}
        className="group flex w-full items-center gap-2 rounded-md px-1 py-0.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronDown className="-ml-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
        {title} <span className="text-sm font-medium text-muted-foreground">{count}</span>
        {hint && (
          <span className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
            {hint}
          </span>
        )}
      </button>
    </h2>
  )
}

function LaneView({
  lane,
  cards,
  collapsed,
  onToggle,
  ...props
}: BoardColumnsProps & Collapse & { lane: Lane; cards: Card[] }): React.JSX.Element {
  const drop = useDropTarget(props, { column: 'in_progress', lane }, cards)
  const style = LANE_STYLES[lane]
  const Icon = lane === 'focused' ? Pin : lane === 'agents' ? Sparkles : null
  const empty = cards.length === 0 || collapsed
  const Chevron = collapsed ? ChevronRight : ChevronDown
  const action = `${collapsed ? 'Expand' : 'Collapse'} ${LANE_NAMES[lane]}`
  return (
    <section
      aria-label={LANE_NAMES[lane]}
      {...drop.handlers}
      className={cn(
        'flex flex-col gap-1.5 rounded-[10px] transition-colors',
        empty ? 'px-2 py-1.5' : 'p-2',
        style.box,
        drop.over && 'ring-2 ring-info/50'
      )}
    >
      <h3
        className={cn(
          'text-xs font-semibold tracking-wide uppercase',
          style.head,
          empty && 'opacity-70'
        )}
      >
        <button
          type="button"
          aria-label={action}
          aria-expanded={!collapsed}
          title={action}
          onClick={onToggle}
          className="flex w-full items-center gap-1.5 rounded-sm px-0.5 text-left uppercase outline-none hover:opacity-70 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Chevron className="size-3 shrink-0" />
          {Icon && <Icon className="size-[11px] shrink-0" />}
          {LANE_NAMES[lane]}
          {(lane !== 'focused' || collapsed) && <span className="font-medium">{cards.length}</span>}
          {LANE_HINTS[lane] && !collapsed && (
            <span className="ml-auto font-normal tracking-normal normal-case">
              {LANE_HINTS[lane]}
            </span>
          )}
          {cards.length === 0 && !collapsed && lane === 'focused' && (
            <span className="ml-auto font-normal tracking-normal normal-case">
              Nothing yet: drop a card here
            </span>
          )}
        </button>
      </h3>
      {!collapsed && <CardList cards={cards} drop={drop} lineClassName="-my-1" {...props} />}
    </section>
  )
}

/** The cards of one place, with a line where a dragged card would land. */
function CardList({
  cards,
  drop,
  lineClassName,
  ...props
}: BoardColumnsProps & {
  cards: Card[]
  drop: DropTarget
  lineClassName: string
}): React.JSX.Element {
  // Net zero height, so the cards don't shift under the pointer while dragging.
  const line = (
    <div
      role="separator"
      aria-label="Drop here"
      className={cn('h-0.5 shrink-0 rounded-full bg-info', lineClassName)}
    />
  )
  return (
    <>
      {cards.map((card) => (
        <Fragment key={card.id}>
          {drop.line === card.id && line}
          <CardView card={card} {...props} />
        </Fragment>
      ))}
      {drop.line === null && line}
    </>
  )
}

function CardView({
  card,
  snapshot,
  now,
  selectedId,
  onSelect,
  onMove,
  onKeep,
  onNotMine,
  onAlreadyDone,
  onSendToBottom,
  onSetTopic,
  onNewTopic,
  onShowTopic,
  readOnly
}: BoardColumnsProps & { card: Card }): React.JSX.Element {
  const topic = snapshot.topics.find((each) => each.id === card.topicId)
  const openTopics = snapshot.topics.filter((each) => each.closedAt === null)
  const links = linkViews(snapshot, card)
  const ms = cardTime(snapshot, card.id, now)
  const focused = card.column === 'in_progress' && card.lane === 'focused'
  const done = card.column === 'done'
  const selected = selectedId === card.id
  const agent = openAgentSpan(snapshot, card.id)
  const tab = herdrTab(links)
  const quote = card.isAsk ? askQuote(links) : null
  const why = latestTrail(snapshot, card.id)
  const nowHere = snapshot.now?.cardId === card.id ? snapshot.now : null

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={readOnly}>
        <article
          aria-label={card.title}
          aria-current={selected || undefined}
          tabIndex={0}
          draggable={!readOnly}
          data-card-id={card.id}
          onDragStart={(event) => {
            event.dataTransfer.setData(CARD_DRAG_TYPE, card.id)
            event.dataTransfer.effectAllowed = 'move'
          }}
          onClick={() => onSelect(card.id)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSelect(card.id)
            }
          }}
          className={cn(
            'relative cursor-pointer rounded-lg border bg-card px-2.5 py-2 text-sm shadow-[0_1px_2px_rgb(0_0_0/0.04)] outline-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring',
            card.isAsk && 'border-dashed border-input',
            focused && 'border-info px-3 py-2.5 shadow-[0_0_0_3px_var(--info-tint)]',
            done && 'shadow-none',
            selected && 'outline-2 -outline-offset-1 outline-primary'
          )}
        >
          <div className="flex items-start gap-[7px]">
            <span
              aria-hidden
              className="w-[3px] shrink-0 self-stretch rounded-xs"
              style={{ background: cardBarColour(card, ms) }}
            />
            <span
              className={cn(
                'min-w-0 flex-1 font-semibold',
                focused && 'text-base',
                done &&
                  'font-medium text-muted-foreground line-through decoration-(--input) decoration-1'
              )}
            >
              {card.title}
            </span>
            {!card.isAsk && (
              <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {formatDuration(ms)}
                {focused && ' today'}
              </span>
            )}
          </div>

          {agent && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-agent">
              <Spinner />
              <span className="truncate">
                Claude{tab ? ` in herdr "${tab}"` : ''} · working {formatMinutes(now - agent.start)}
              </span>
            </p>
          )}

          {(links.length > 0 || card.isAsk || card.fromYesterday || card.label || topic) && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {card.isAsk && <Chip tone="new">New ask</Chip>}
              {topic && <TopicChip topic={topic} onClick={() => onShowTopic(topic.id)} />}
              {card.label && <LabelChip label={card.label} />}
              {chipRows(links).map((row) =>
                'agents' in row ? (
                  <span key="agents" className="contents">
                    <Chip icon={linkIcon('claude-session')}>
                      {`Claude · ${row.agents.count} agents`}
                    </Chip>
                    {row.agents.asking > 0 && (
                      <Chip tone="agent">{`${row.agents.asking} asked a question`}</Chip>
                    )}
                    {row.agents.working > 0 && (
                      <Chip tone="agent">{`${row.agents.working} working`}</Chip>
                    )}
                  </span>
                ) : 'branches' in row ? (
                  <Chip key="branches" icon={linkIcon('branch')}>
                    {`${row.branches} branches`}
                  </Chip>
                ) : 'group' in row ? (
                  <Chip key={row.group.key} icon={linkIcon('slack')} title={row.group.label}>
                    {`${row.group.name} · ${row.group.links.length}`}
                  </Chip>
                ) : (
                  <span key={row.link.key} className="contents">
                    <Chip
                      icon={linkIcon(row.link.kind)}
                      mono={row.link.mono}
                      title={
                        row.link.kind === 'slack'
                          ? row.link.label
                          : (row.link.info?.title ?? row.link.key)
                      }
                    >
                      {chipLabel(row.link)}
                    </Chip>
                    {row.link.state && (
                      <Chip tone={row.link.tone} title={`${row.link.label}: ${row.link.state}`}>
                        {row.link.state}
                      </Chip>
                    )}
                  </span>
                )
              )}
            </div>
          )}

          {quote ? (
            <p className="mt-1.5 border-l-2 border-border px-2 py-0.5 text-xs text-muted-foreground">
              <MessageSquareQuote className="mr-1 inline size-3 align-[-2px]" />
              {`"${quote.text}"`} · {quote.author}, {formatClock(quote.ts)}
            </p>
          ) : done && card.doneAt ? (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Done at {formatClock(card.doneAt)}
              {why ? `: ${why.text}` : ''}
            </p>
          ) : (
            why && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                {why.text}
                <span className="tabular-nums"> · {formatClock(why.ts)}</span>
              </p>
            )
          )}

          {focused && nowHere && (
            <p className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 text-xs text-muted-foreground">
              <span>Now in</span>
              <b className="truncate font-medium text-foreground">{nowHere.label}</b>
            </p>
          )}

          {card.isAsk && !readOnly && (
            <div className="mt-2 flex gap-1.5">
              <Button
                size="xs"
                className="px-2"
                onClick={(event) => {
                  event.stopPropagation()
                  onKeep(card)
                }}
              >
                Keep
              </Button>
              <Button
                size="xs"
                variant="outline"
                className="px-2"
                onClick={(event) => {
                  event.stopPropagation()
                  onNotMine(card)
                }}
              >
                Not mine
              </Button>
              <Button
                size="xs"
                variant="outline"
                className="px-2"
                onClick={(event) => {
                  event.stopPropagation()
                  onAlreadyDone(card)
                }}
              >
                Already done
              </Button>
            </div>
          )}
        </article>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={`Move ${card.title}`}
          className="z-50 min-w-44 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          <ContextMenu.Label className="px-2 py-1 text-xs text-muted-foreground">
            Move to
          </ContextMenu.Label>
          {PLACES.filter((place) => !samePlace(card, place)).map((place) => (
            <ContextMenu.Item
              key={`${place.column}-${place.lane}`}
              className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover"
              onSelect={() => onMove(card, place)}
            >
              {placeName(place.column, place.lane)}
            </ContextMenu.Item>
          ))}
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item
            className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover"
            onSelect={() => onSendToBottom(card)}
          >
            Move to the bottom of {placeName(card.column, card.lane)}
          </ContextMenu.Item>
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Label className="px-2 py-1 text-xs text-muted-foreground">
            Topic
          </ContextMenu.Label>
          {openTopics.map((each) => (
            <ContextMenu.CheckboxItem
              key={each.id}
              checked={each.id === card.topicId}
              className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover data-[state=checked]:font-medium"
              onSelect={() => {
                if (each.id !== card.topicId) onSetTopic(card, each.id)
              }}
            >
              {each.name}
            </ContextMenu.CheckboxItem>
          ))}
          {card.topicId && (
            <ContextMenu.Item
              className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover"
              onSelect={() => onSetTopic(card, null)}
            >
              No topic
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover"
            onSelect={() => onNewTopic(card)}
          >
            New topic…
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

function AddTaskField({
  onAdd,
  onCancel
}: {
  onAdd: (title: string) => void | Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const [title, setTitle] = useState('')
  return (
    <form
      className="rounded-lg border bg-card p-2 shadow-xs"
      onSubmit={(event) => {
        event.preventDefault()
        if (title.trim()) void onAdd(title.trim())
      }}
    >
      <Input
        autoFocus
        aria-label="New task"
        placeholder="What do you want to do today?"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      />
      <div className="mt-2 flex gap-1.5">
        <Button type="submit" size="xs" className="px-2" disabled={!title.trim()}>
          Add
        </Button>
        <Button type="button" size="xs" variant="ghost" className="px-2" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

interface DropTarget {
  over: boolean
  /** Where the line shows: before this card id, null at the end, undefined for none. */
  line: string | null | undefined
  handlers: {
    onDragOver: (event: DragEvent) => void
    onDragEnter: (event: DragEvent) => void
    onDragLeave: (event: DragEvent) => void
    onDrop: (event: DragEvent) => void
  }
}

/** The card the pointer is above, by the middle of each card; null below them all. */
function cardBelow(event: DragEvent): string | null {
  const cards = event.currentTarget.querySelectorAll<HTMLElement>('[data-card-id]')
  for (const card of cards) {
    const box = card.getBoundingClientRect()
    if (event.clientY < box.top + box.height / 2) return card.dataset.cardId ?? null
  }
  return null
}

/** Dropping a card just before itself or the card after it leaves it where it is. */
function staysPut(cards: Card[], cardId: string, beforeId: string | null): boolean {
  const index = cards.findIndex((each) => each.id === cardId)
  if (index === -1) return false
  return beforeId === cardId || beforeId === (cards[index + 1]?.id ?? null)
}

function useDropTarget(
  { snapshot, onMove, onPlace }: Pick<BoardColumnsProps, 'snapshot' | 'onMove' | 'onPlace'>,
  place: Place,
  cards: Card[]
): DropTarget {
  const [over, setOver] = useState(false)
  const [beforeId, setBeforeId] = useState<string | null>(null)
  // Focused holds one card, so a spot in it means nothing.
  const ordered = !(place.column === 'in_progress' && place.lane === 'focused')
  const carriesCard = (event: DragEvent): boolean =>
    event.dataTransfer.types.includes(CARD_DRAG_TYPE)
  return {
    over,
    line: over && ordered ? beforeId : undefined,
    handlers: {
      onDragOver: (event) => {
        if (!carriesCard(event)) return
        event.preventDefault()
        // A lane inside the column is the more exact target.
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        setBeforeId(cardBelow(event))
      },
      onDragEnter: (event) => {
        if (carriesCard(event)) setOver(true)
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (event) => {
        setOver(false)
        const cardId = event.dataTransfer.getData(CARD_DRAG_TYPE)
        const card = snapshot.cards.find((each) => each.id === cardId)
        if (!card) return
        event.preventDefault()
        event.stopPropagation()
        const before = cardBelow(event)
        if (!ordered) onMove(card, place)
        else if (!staysPut(cards, card.id, before)) onPlace(card, place, before)
      }
    }
  }
}
