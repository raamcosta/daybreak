import { createContext, createElement, useContext, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers,
  Lock,
  PinOff,
  SquareTerminal,
  Tag,
  X
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import {
  CARD_LABELS,
  LABEL_NAMES,
  placeName,
  type Actor,
  keyFromPaste,
  type AskProposal,
  type AskResult,
  type BoardSnapshot,
  type Card,
  type CardLabel,
  type Topic
} from '@shared/board'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { cn } from '@renderer/lib/utils'
import {
  ACTOR_NAMES,
  PLACES,
  agentTime,
  cardTime,
  cardTimeByApp,
  formatClock,
  formatWhen,
  formatDuration,
  detailRows,
  rowKindName,
  linkViews,
  samePlace,
  taskColour,
  trailOf,
  type DetailRow,
  type LinkGroup,
  type LinkView,
  type Place
} from './boardModel'
import { AskAi } from './AskAi'
import { linkIcon, openUrl } from './boardActions'
import { Chip, LabelChip, MENU_ITEM, TopicChip, type ChipTone } from './parts'

export interface CardActions {
  onMove: (card: Card, place: Place) => void
  onRename: (card: Card, title: string) => Promise<boolean>
  onLink: (card: Card, key: string) => Promise<boolean>
  onUnlink: (card: Card, key: string) => void
  /** null takes the label off. */
  onLabel: (card: Card, label: CardLabel | null) => void
  onMarkDone: (card: Card) => void
  onKeep: (card: Card) => void
  onNotMine: (card: Card) => void
  onDismiss: (card: Card) => void
  /** Puts the card in a topic, or out of any (null). */
  onSetTopic: (card: Card, topicId: string | null) => void
  /** Makes a topic with this name and puts the card in it. */
  onCreateTopic: (card: Card, name: string) => Promise<boolean>
  /** The AI's plan for a change to this card I ask for in my own words. */
  onAsk: (card: Card, text: string) => Promise<AskProposal>
  onApplyAsk: (id: string) => Promise<AskResult>
  /** Brings up the herdr tab a session or pane link is open in. */
  onOpenInHerdr: (key: string) => void
  /** A new Claude session in herdr with the card's details typed in; false when it failed. */
  onNewClaude: (card: Card) => Promise<boolean>
}

const PLACE_TONES: Record<string, ChipTone> = {
  focused: 'info',
  agents: 'agent',
  waiting_me: 'warning',
  waiting_others: 'neutral',
  today: 'neutral',
  done: 'ok'
}

const ACTOR_DOTS: Record<Actor, string> = {
  you: 'bg-primary',
  claude: 'bg-agent',
  rules: 'bg-input',
  event: 'bg-success'
}

/** The selected card: its links, its time today, why it is where it is, and what I can do with it. */
export function CardDetail({
  snapshot,
  card,
  now,
  onClose,
  readOnly = false,
  naming = false,
  ...actions
}: CardActions & {
  snapshot: BoardSnapshot
  card: Card
  now: number
  onClose: () => void
  /** A past day: the details show, nothing can be changed. */
  readOnly?: boolean
  /** Opens with the field to name a new topic for the card. */
  naming?: boolean
}): React.JSX.Element {
  const [confirmDismiss, setConfirmDismiss] = useState(false)
  const [newTopic, setNewTopic] = useState(naming && !readOnly)
  const topic = snapshot.topics.find((each) => each.id === card.topicId)
  const links = linkViews(snapshot, card)
  const focused = card.column === 'in_progress' && card.lane === 'focused'
  const done = card.column === 'done'

  return (
    <aside aria-label={`Details of ${card.title}`} className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <div className="flex items-start gap-2">
          {readOnly ? (
            <h3 className="mb-1 min-w-0 flex-1 text-[15px] leading-[21px] font-semibold">
              {card.title}
            </h3>
          ) : (
            <Title card={card} onRename={(title) => actions.onRename(card, title)} />
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close the details"
            className="-mt-0.5 -mr-1.5 text-muted-foreground"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <Chip tone={PLACE_TONES[card.lane ?? card.column]}>
            {placeName(card.column, card.lane)}
          </Chip>
          {readOnly ? (
            card.label && <LabelChip label={card.label} />
          ) : (
            <LabelMenu card={card} onLabel={(label) => actions.onLabel(card, label)} />
          )}
          {readOnly ? (
            topic && <TopicChip topic={topic} />
          ) : (
            <TopicMenu
              card={card}
              topic={topic}
              topics={snapshot.topics.filter((each) => each.closedAt === null)}
              onSetTopic={(topicId) => actions.onSetTopic(card, topicId)}
              onNew={() => setNewTopic(true)}
            />
          )}
          {card.isAsk && <Chip tone="new">New ask</Chip>}
          {done && card.doneAt ? (
            <Chip>Done at {formatClock(card.doneAt)}</Chip>
          ) : (
            <Chip>
              {card.fromYesterday ? 'Added yesterday' : `Added ${formatClock(card.createdAt)}`}
            </Chip>
          )}
        </div>

        {newTopic && (
          <NewTopicField
            onCancel={() => setNewTopic(false)}
            onCreate={async (name) => {
              if (await actions.onCreateTopic(card, name)) setNewTopic(false)
            }}
          />
        )}
        <LinksSection
          links={links}
          readOnly={readOnly}
          onLink={(key) => actions.onLink(card, key)}
          onUnlink={(key) => actions.onUnlink(card, key)}
          onOpenInHerdr={actions.onOpenInHerdr}
        />
        {!readOnly && !done && !hasLiveAgent(links) && (
          <NewClaudeSession onOpen={() => actions.onNewClaude(card)} />
        )}
        {!readOnly && (
          <Section title="Ask AI">
            <AskAi
              key={card.id}
              onAsk={(text) => actions.onAsk(card, text)}
              onApply={actions.onApplyAsk}
            />
          </Section>
        )}
        <TimeSection snapshot={snapshot} card={card} now={now} />
        <TrailSection snapshot={snapshot} card={card} />
        <LockNote card={card} />
      </div>
      {!readOnly && (
        <div className="flex flex-wrap gap-1.5 border-t px-4 py-2.5">
          {card.isAsk ? (
            <>
              <Button size="sm" onClick={() => actions.onKeep(card)}>
                Keep
              </Button>
              <Button size="sm" variant="outline" onClick={() => actions.onNotMine(card)}>
                Not mine
              </Button>
              <Button size="sm" variant="outline" onClick={() => actions.onMarkDone(card)}>
                Already done
              </Button>
            </>
          ) : (
            !done && (
              <Button size="sm" onClick={() => actions.onMarkDone(card)}>
                Mark done
              </Button>
            )
          )}
          <MoveMenu card={card} onMove={(place) => actions.onMove(card, place)} />
          {focused && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => actions.onMove(card, { column: 'in_progress', lane: 'waiting_me' })}
            >
              <PinOff />
              Unfocus
            </Button>
          )}
          {!card.isAsk && (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto text-muted-foreground"
              onClick={() => setConfirmDismiss(true)}
            >
              Dismiss
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmDismiss}
        title="Take this card off the board?"
        description={`"${card.title}" leaves the board. Its time stays in your day.`}
        confirm="Dismiss"
        cancel="Keep it"
        onConfirm={() => {
          setConfirmDismiss(false)
          actions.onDismiss(card)
        }}
        onCancel={() => setConfirmDismiss(false)}
      />
    </aside>
  )
}

function Title({
  card,
  onRename
}: {
  card: Card
  onRename: (title: string) => Promise<boolean>
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(card.title)
  // Enter saves, and the blur that follows must not save a second time.
  const saving = useRef(false)

  if (!editing) {
    return (
      <h3 className="mb-1 min-w-0 flex-1 text-[15px] leading-[21px] font-semibold">
        <button
          type="button"
          title="Rename"
          aria-label={`Rename ${card.title}`}
          className="-mx-1 rounded-sm px-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            setDraft(card.title)
            setEditing(true)
          }}
        >
          {card.title}
        </button>
      </h3>
    )
  }

  const save = async (): Promise<void> => {
    if (saving.current) return
    const title = draft.trim()
    if (!title || title === card.title) {
      setEditing(false)
      return
    }
    saving.current = true
    const ok = await onRename(title)
    saving.current = false
    if (ok) setEditing(false)
  }

  return (
    <form
      className="mb-1 flex-1"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <Input
        autoFocus
        aria-label="Card title"
        className="h-8 text-[15px] font-semibold"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setEditing(false)
        }}
      />
    </form>
  )
}

function Section({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="mb-4">
      <h4 className="mb-1.5 text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {title}
      </h4>
      {children}
    </section>
  )
}

/** A conversation's messages, folded into one row until opened. */
function LinkGroupItem({
  group,
  onUnlink,
  first = true
}: {
  group: LinkGroup
  onUnlink: (key: string) => void
  first?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <li className="flex flex-col">
      <div className="group flex min-w-0 items-center gap-[7px] rounded-md px-1.5 py-1 hover:bg-hover">
        <span className="w-[46px] shrink-0 text-xs text-muted-foreground">
          {first ? 'Slack' : ''}
        </span>
        {createElement(linkIcon('slack'), { className: 'size-3 shrink-0 text-muted-foreground' })}
        <button
          type="button"
          aria-expanded={open}
          title={open ? 'Hide the messages' : 'Show the messages'}
          className="flex min-w-0 items-center gap-1 truncate text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{group.label}</span>
        </button>
        <button
          type="button"
          aria-label="Open the newest message"
          title={`Open ${group.url}`}
          className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => openUrl(group.url)}
        >
          <ExternalLink aria-hidden className="size-3 shrink-0" />
        </button>
      </div>
      {open && (
        <ul className="ml-[53px] flex flex-col">
          {group.links.map((link) => (
            <LinkItem key={link.key} link={link} onUnlink={onUnlink} nested />
          ))}
        </ul>
      )}
    </li>
  )
}

function rowName(row: DetailRow): string {
  return 'branches' in row ? 'Branch' : rowKindName(row)
}

/** Closed at first: a card's branches are often many, and seldom what I look for. */
function BranchesItem({
  branches,
  onUnlink,
  first
}: {
  branches: LinkView[]
  onUnlink: (key: string) => void
  first: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <li className="flex flex-col">
      <div className="flex min-w-0 items-center gap-[7px] rounded-md px-1.5 py-1 hover:bg-hover">
        <span className="w-[46px] shrink-0 text-xs text-muted-foreground">
          {first ? 'Branch' : ''}
        </span>
        {createElement(linkIcon('branch'), { className: 'size-3 shrink-0 text-muted-foreground' })}
        <button
          type="button"
          aria-expanded={open}
          title={open ? 'Hide the branches' : 'Show the branches'}
          className="flex min-w-0 items-center gap-1 truncate text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{`${branches.length} branches`}</span>
        </button>
      </div>
      {open && (
        <ul className="ml-[53px] flex flex-col">
          {branches.map((link) => (
            <LinkItem key={link.key} link={link} onUnlink={onUnlink} nested />
          ))}
        </ul>
      )}
    </li>
  )
}

function LinkItem({
  link,
  onUnlink,
  nested = false,
  first = true
}: {
  link: LinkView
  onUnlink: (key: string) => void
  /** Inside a conversation: the kind is already said above. */
  nested?: boolean
  /** The first link of its kind, which says the kind. */
  first?: boolean
}): React.JSX.Element {
  const readOnly = useContext(ReadOnlyLinks)
  const openInHerdr = useContext(OpenInHerdr)
  const url = link.url
  // Past days too: a click only opens herdr, it never changes the board.
  const herdr = (link.openInHerdr || link.resumable) && openInHerdr
  const where = link.tab ? `the herdr tab "${link.tab}"` : 'its herdr tab'
  return (
    <li className="group flex min-w-0 items-center gap-[7px] rounded-md px-1.5 py-1 hover:bg-hover">
      {!nested && (
        <span className="w-[46px] shrink-0 text-xs text-muted-foreground">
          {first ? link.kindName : ''}
        </span>
      )}
      {createElement(linkIcon(link.kind), { className: 'size-3 shrink-0 text-muted-foreground' })}
      {herdr || url ? (
        // The whole row up to the chips opens it, so where it is open and the arrow are targets too.
        <button
          type="button"
          aria-label={herdr && link.where ? `${link.label} in "${link.where}"` : link.label}
          title={
            link.resumable && herdr
              ? 'Resume this session in herdr, where it was'
              : herdr
                ? `Open ${where}`
                : `Open ${url}`
          }
          className="group/open flex min-w-0 items-center gap-[7px] rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => (herdr ? openInHerdr(link.key) : url && openUrl(url))}
        >
          {/* The name keeps its room; where it is open gives way first. */}
          <span
            className={cn(
              'min-w-0 shrink truncate group-hover/open:underline',
              link.mono && 'font-mono text-xs'
            )}
          >
            {link.label}
          </span>
          {herdr && link.where && (
            <span className="min-w-0 shrink-[1000] truncate text-xs text-muted-foreground">
              {`in "${link.where}"`}
            </span>
          )}
          <ExternalLink aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        <span className={cn('min-w-0 truncate', link.mono && 'font-mono text-xs')}>
          {link.label}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {link.state && <Chip tone={link.tone}>{link.state}</Chip>}
        <button
          type="button"
          hidden={readOnly}
          aria-label={`Unlink ${link.label}`}
          title="Unlink"
          className="rounded-sm p-0.5 text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onUnlink(link.key)}
        >
          <X className="size-3" />
        </button>
      </span>
    </li>
  )
}

// Deep inside the links list, where passing a prop down every level would add only noise.
const ReadOnlyLinks = createContext(false)
const OpenInHerdr = createContext<((key: string) => void) | null>(null)

function LinksSection({
  links,
  readOnly,
  onLink,
  onUnlink,
  onOpenInHerdr
}: {
  links: LinkView[]
  readOnly: boolean
  onLink: (key: string) => Promise<boolean>
  onUnlink: (key: string) => void
  onOpenInHerdr: (key: string) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string>()

  const add = async (): Promise<void> => {
    const key = keyFromPaste(text)
    if (!key) {
      setProblem('Paste a web link, or a ticket key like ABC-101.')
      return
    }
    if (links.some((link) => link.key === key)) {
      setProblem('This card already has that link.')
      return
    }
    if (await onLink(key)) {
      setText('')
      setProblem(undefined)
    }
  }

  return (
    <Section title="Linked">
      {links.length === 0 && (
        <p className="px-1.5 pb-1 text-xs text-muted-foreground">Nothing linked yet.</p>
      )}
      <ReadOnlyLinks.Provider value={readOnly}>
        <OpenInHerdr.Provider value={onOpenInHerdr}>
          <ul className="flex flex-col">
            {detailRows(links).map((row, index, rows) => {
              // The kind is said once, on the first row of it.
              const first = index === 0 || rowName(rows[index - 1]) !== rowName(row)
              if ('branches' in row)
                return (
                  <BranchesItem
                    key="branches"
                    branches={row.branches}
                    onUnlink={onUnlink}
                    first={first}
                  />
                )
              return 'link' in row ? (
                <LinkItem key={row.link.key} link={row.link} onUnlink={onUnlink} first={first} />
              ) : (
                <LinkGroupItem
                  key={row.group.key}
                  group={row.group}
                  onUnlink={onUnlink}
                  first={first}
                />
              )
            })}
          </ul>
        </OpenInHerdr.Provider>
      </ReadOnlyLinks.Provider>
      <form
        hidden={readOnly}
        className="mt-1.5 px-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <Input
          aria-label="Add a link"
          placeholder="Paste a link or a ticket key, then press Enter"
          className="h-6 text-xs"
          value={text}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => {
            setText(event.target.value)
            setProblem(undefined)
          }}
        />
        {problem && (
          <p role="alert" className="mt-1 text-xs text-error">
            {problem}
          </p>
        )}
      </form>
    </Section>
  )
}

/** Whether a linked Claude session, or an agent in a linked pane, is open in herdr now. */
function hasLiveAgent(links: LinkView[]): boolean {
  return links.some(
    (link) => link.openInHerdr && (link.kind === 'claude-session' || !!link.info?.pane?.status)
  )
}

function NewClaudeSession({ onOpen }: { onOpen: () => Promise<boolean> }): React.JSX.Element {
  const [opening, setOpening] = useState(false)
  return (
    <div className="mt-1 px-1.5">
      <Button
        size="sm"
        variant="outline"
        disabled={opening}
        title="Opens Claude in a new herdr pane, with this card's details typed in for you to send"
        onClick={async () => {
          setOpening(true)
          await onOpen()
          setOpening(false)
        }}
      >
        <SquareTerminal className="size-3.5" />
        {opening ? 'Opening Claude…' : 'New Claude session'}
      </Button>
    </div>
  )
}

function TimeSection({
  snapshot,
  card,
  now
}: {
  snapshot: BoardSnapshot
  card: Card
  now: number
}): React.JSX.Element {
  const total = cardTime(snapshot, card.id, now)
  const rows = cardTimeByApp(snapshot, card.id, now)
  const agent = agentTime(snapshot, card.id, now)
  const longest = Math.max(1, agent, ...rows.map((row) => row.ms))
  const colour = taskColour(card.colour)

  return (
    <Section title={`Time today · ${formatDuration(total)}`}>
      {rows.length === 0 && agent === 0 && (
        <p className="px-0.5 text-xs text-muted-foreground">No time on this card today.</p>
      )}
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <TimeBar key={row.name} name={row.name} ms={row.ms} longest={longest} colour={colour} />
        ))}
        {agent > 0 && (
          <TimeBar
            name="Claude, on its own"
            ms={agent}
            longest={longest}
            colour="var(--agent)"
            agent
          />
        )}
      </div>
    </Section>
  )
}

function TimeBar({
  name,
  ms,
  longest,
  colour,
  agent = false
}: {
  name: string
  ms: number
  longest: number
  colour: string
  agent?: boolean
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-[110px_1fr_46px] items-center gap-2 text-xs">
      <span className={cn('truncate', agent && 'text-agent')}>{name}</span>
      <i
        aria-hidden
        className="h-1.5 rounded-[3px] opacity-80"
        style={{ width: `${Math.max(2, (ms / longest) * 100)}%`, background: colour }}
      />
      <span className="text-right text-muted-foreground tabular-nums">{formatDuration(ms)}</span>
    </div>
  )
}

function TrailSection({
  snapshot,
  card
}: {
  snapshot: BoardSnapshot
  card: Card
}): React.JSX.Element {
  const trail = trailOf(snapshot, card.id)
  return (
    <Section title="Why it's here">
      {trail.length === 0 && (
        <p className="px-0.5 text-xs text-muted-foreground">No moves recorded yet.</p>
      )}
      <ol className="pl-1">
        {trail.map((entry, index) => (
          <li
            key={`${entry.ts}-${index}`}
            title={ACTOR_NAMES[entry.actor]}
            className="relative pb-2.5 pl-4 text-xs text-muted-foreground last:pb-0"
          >
            <span
              aria-hidden
              className={cn(
                'absolute top-[5px] left-0 size-[7px] rounded-full',
                ACTOR_DOTS[entry.actor]
              )}
            />
            {index < trail.length - 1 && (
              <span aria-hidden className="absolute top-3.5 bottom-0 left-[3px] w-px bg-border" />
            )}
            <span className="mr-1 tabular-nums">{formatWhen(entry.ts, snapshot.date)}</span>
            {entry.text}
          </li>
        ))}
      </ol>
    </Section>
  )
}

function LockNote({ card }: { card: Card }): React.JSX.Element | null {
  const verbs = [
    card.locks.place && 'move',
    card.locks.title && 'rename',
    card.locks.label && 'relabel',
    card.locks.topic && 'change the topic of'
  ].filter((verb): verb is string => typeof verb === 'string')
  if (verbs.length === 0) return null
  const list = verbs.length === 1 ? verbs[0] : `${verbs.slice(0, -1).join(', ')} or ${verbs.at(-1)}`
  return (
    <p className="mt-1.5 flex items-start gap-[5px] rounded-md bg-muted px-2 py-1.5 text-xs text-muted-foreground">
      <Lock className="mt-0.5 size-[11px] shrink-0" />
      <span>
        Your edits win. The AI and the rules won&apos;t {list} this card again. A merged PR or a
        done ticket can still move it to Done.
      </span>
    </p>
  )
}

function MoveMenu({
  card,
  onMove
}: {
  card: Card
  onMove: (place: Place) => void
}): React.JSX.Element {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button size="sm" variant="outline">
          Move to…
          <ChevronDown />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-40 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {PLACES.filter((place) => !samePlace(card, place)).map((place) => (
            <DropdownMenu.Item
              key={`${place.column}-${place.lane}`}
              className="cursor-default rounded-sm px-2 py-1 outline-none select-none data-highlighted:bg-hover"
              onSelect={() => onMove(place)}
            >
              {placeName(place.column, place.lane)}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** The card's label as a chip; it opens the list of labels. */
function LabelMenu({
  card,
  onLabel
}: {
  card: Card
  onLabel: (label: CardLabel | null) => void
}): React.JSX.Element {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={card.label ? `Label: ${LABEL_NAMES[card.label]}. Change it` : 'Add a label'}
          className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 text-[10.5px] leading-4 text-foreground/75 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Tag className="size-2.5" />
          {card.label ? LABEL_NAMES[card.label] : 'Add a label'}
          <ChevronDown className="size-2.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-40 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {CARD_LABELS.map((label) => (
            <DropdownMenu.Item key={label} className={MENU_ITEM} onSelect={() => onLabel(label)}>
              <Check className={cn('size-3.5', card.label !== label && 'invisible')} />
              {LABEL_NAMES[label]}
            </DropdownMenu.Item>
          ))}
          {card.label && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onLabel(null)}>
                <span className="size-3.5" />
                No label
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** The card's topic: pick another, take it out, or start a new one. */
function TopicMenu({
  card,
  topic,
  topics,
  onSetTopic,
  onNew
}: {
  card: Card
  topic: Topic | undefined
  /** The open topics. */
  topics: Topic[]
  onSetTopic: (topicId: string | null) => void
  onNew: () => void
}): React.JSX.Element {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={topic ? `Topic: ${topic.name}. Change it` : 'Add to a topic'}
          className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 text-[10.5px] leading-4 text-foreground/75 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          {topic ? (
            <i
              aria-hidden
              className="size-1.5 rounded-full"
              style={{ background: taskColour(topic.colour) }}
            />
          ) : (
            <Layers className="size-2.5" />
          )}
          {topic ? topic.name : 'Add to a topic'}
          <ChevronDown className="size-2.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-44 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {topics.map((each) => (
            <DropdownMenu.Item
              key={each.id}
              className={MENU_ITEM}
              onSelect={() => {
                if (each.id !== card.topicId) onSetTopic(each.id)
              }}
            >
              <Check className={cn('size-3.5', card.topicId !== each.id && 'invisible')} />
              {each.name}
            </DropdownMenu.Item>
          ))}
          {topics.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-border" />}
          {card.topicId && (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onSetTopic(null)}>
              <span className="size-3.5" />
              No topic
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={onNew}>
            <span className="size-3.5" />
            New topic…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function NewTopicField({
  onCreate,
  onCancel
}: {
  onCreate: (name: string) => void | Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  return (
    <form
      className="mb-3 flex gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim()) void onCreate(name.trim())
      }}
    >
      <Input
        autoFocus
        aria-label="New topic"
        placeholder="Name the topic, e.g. Dark mode"
        className="h-7 text-sm"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      />
      <Button type="submit" size="sm" disabled={!name.trim()}>
        Add
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  )
}
