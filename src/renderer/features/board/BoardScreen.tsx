import { useCallback, useState } from 'react'
import {
  Activity,
  CirclePause,
  History,
  Plus,
  PowerOff,
  RefreshCw,
  TriangleAlert
} from 'lucide-react'
import { placeName, type BoardApi, type BoardSnapshot, type Card } from '@shared/board'
import { useNavigate } from '@renderer/app/navigation'
import { PaneDivider } from '@renderer/components/shell/PaneDivider'
import { Button } from '@renderer/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@renderer/components/ui/tooltip'
import { usePaneWidth, type PaneSize } from '@renderer/lib/usePaneWidth'
import { localDay } from '../runs/runModel'
import { AnalyticsTab } from '../analytics/AnalyticsTab'
import { BoardTabs, type BoardTab } from '../analytics/BoardTabs'
import { requestAddTask, useAddTaskRequests } from './addTask'
import { BoardColumns } from './BoardColumns'
import { formatAgo, formatClock, samePlace, type Place } from './boardModel'
import { CardDetail, type CardActions } from './CardDetail'
import { DayPicker } from './DayPicker'
import { DayRibbon, type LinkTime } from './DayRibbon'
import { TopicBar } from './TopicBar'
import { openBoardEvents } from './events/openBoardEvents'
import { toast } from 'sonner'
import { attempt } from './boardActions'
import { useBoardNow, useBoardSnapshot } from './useBoardSnapshot'
import { setBoardView, useBoardView, useViewedBoard, type ViewedBoard } from './useBoardView'
import { useRefreshOnFocus } from './useRefreshOnFocus'

const DETAIL_SIZE: PaneSize = {
  key: 'board-detail',
  defaultWidth: 340,
  min: 280,
  max: 560,
  keep: 520,
  edge: 'left'
}

/**
 * The Board: my day as a ribbon, today's cards in Today, In progress (four
 * lanes) and Done, and the selected card's details.
 */
export function BoardScreen(): React.JSX.Element {
  const { snapshot, error, api, now, past } = useViewedBoard()
  useRefreshOnFocus(api)
  const canRebuild = past?.mode === 'saved' && past.result?.canReplay
  const waiting = past?.result
    ? canRebuild
      ? 'Nothing was saved that day. Pick "Today\'s rules" above to rebuild it from its events.'
      : (past.result.message ?? 'Nothing to show for this day.')
    : past?.mode === 'replay'
      ? 'Replaying the day…'
      : 'Loading…'

  return (
    <TooltipProvider delayDuration={150}>
      <section aria-label="Board" className="flex h-full flex-col">
        {past && <PastDayBanner past={past} />}
        {error && !snapshot && (
          <p role="alert" className="p-4 text-sm text-error">
            {error}
          </p>
        )}
        {!snapshot && !error && <p className="p-4 text-sm text-muted-foreground">{waiting}</p>}
        {snapshot && <BoardBody snapshot={snapshot} now={now} api={api} readOnly={!!past} />}
      </section>
    </TooltipProvider>
  )
}

function BoardBody({
  snapshot,
  now,
  api,
  readOnly
}: {
  snapshot: BoardSnapshot
  now: number
  api: BoardApi
  /** A past day: shown, never changed. */
  readOnly: boolean
}): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string>()
  const detail = usePaneWidth(DETAIL_SIZE)
  const selected = snapshot.cards.find((card) => card.id === selectedId)
  const [tab, setTab] = useState<BoardTab>('board')
  const [topicId, setTopicId] = useState<string | null>(null)
  // Bumped to open the details with the field for a new topic.
  const [naming, setNaming] = useState(0)
  const shownTopic = snapshot.topics.find((topic) => topic.id === topicId) ?? null
  useAddTaskRequests(
    useCallback(() => {
      if (tab === 'board') return
      // Today's field only listens once the cards are back on screen.
      setTab('board')
      setTimeout(requestAddTask)
    }, [tab])
  )

  // Kept the same between renders, so picking a card doesn't draw the ribbon again.
  const linkTime = useCallback<LinkTime>(
    async (span, target) => {
      const spanId = span.id
      if (target === 'off') {
        await attempt('Could not take the time off the task', () => api.unlinkTime({ spanId }))
      } else if (target === 'away') {
        await attempt('Could not mark the time as away', () => api.markAway({ spanId }))
      } else {
        await attempt('Could not put the time on the task', () =>
          api.linkTime({ spanId, ...target })
        )
      }
    },
    [api]
  )

  if (snapshot.health.state === 'error') {
    return (
      <EmptyState
        icon={<TriangleAlert className="size-5 text-error" />}
        title="The Board could not start"
      >
        <p role="alert" className="text-sm text-error">
          {snapshot.health.message ?? 'Something went wrong when it started.'}
        </p>
        <p className="text-sm text-muted-foreground">
          Your other screens still work. Quit and open Daybreak again to try once more.
        </p>
      </EmptyState>
    )
  }
  if (snapshot.health.state === 'starting') {
    return <p className="p-4 text-sm text-muted-foreground">The Board is starting…</p>
  }
  if (!readOnly && (snapshot.health.state === 'off' || !snapshot.settings.enabled)) {
    return <BoardOff api={api} />
  }

  const move = async (card: Card, place: Place): Promise<void> => {
    if (samePlace(card, place)) return
    const name = placeName(place.column, place.lane)
    // The Board moves the card that was Focused out by itself.
    await attempt(`Could not move "${card.title}" to ${name}`, () =>
      api.moveCard({ cardId: card.id, column: place.column, lane: place.lane })
    )
  }

  const placeCard = async (card: Card, place: Place, beforeId: string | null): Promise<void> => {
    const name = placeName(place.column, place.lane)
    await attempt(`Could not move "${card.title}" to ${name}`, () =>
      api.placeCard({ cardId: card.id, column: place.column, lane: place.lane, beforeId })
    )
  }

  const actions: CardActions = {
    onMove: (card, place) => void move(card, place),
    onRename: (card, title) =>
      attempt('Could not rename the card', () => api.renameCard({ cardId: card.id, title })),
    onLink: (card, key) =>
      attempt('Could not add the link', () => api.linkCard({ cardId: card.id, key })),
    onLabel: (card, label) =>
      void attempt('Could not change the label', () => api.labelCard({ cardId: card.id, label })),
    onUnlink: (card, key) =>
      void attempt('Could not remove the link', () => api.unlinkCard({ cardId: card.id, key })),
    onMarkDone: (card) => void attempt('Could not mark it done', () => api.markDone(card.id)),
    onKeep: (card) => void attempt('Could not keep the ask', () => api.keepAsk(card.id)),
    onNotMine: (card) => {
      if (card.id === selectedId) setSelectedId(undefined)
      void attempt('Could not dismiss the ask', () => api.dismissAsk(card.id))
    },
    onDismiss: (card) => {
      setSelectedId(undefined)
      void attempt('Could not dismiss the card', () => api.dismissAsk(card.id))
    },
    onSetTopic: (card, topicId) =>
      void attempt('Could not change the topic', () =>
        api.setCardTopic({ cardId: card.id, topicId })
      ),
    onCreateTopic: (card, name) =>
      attempt('Could not add the topic', () => api.createTopic({ name, cardId: card.id })),
    onAsk: (card, text) => api.ask({ cardId: card.id, text }),
    onApplyAsk: (id) => api.applyAsk({ id }),
    onOpenInHerdr: (key) => void attempt('Could not open herdr', () => api.openInHerdr({ key })),
    onNewClaude: (card) =>
      attempt('Could not open a Claude session', async () => {
        const { workspace, tab } = await api.openNewClaude({ cardId: card.id })
        const where = [workspace, tab].filter(Boolean).join(' › ')
        toast.success(where ? `Opened Claude in ${where}` : 'Opened Claude in herdr')
      })
  }
  const shownCards = shownTopic
    ? { ...snapshot, cards: snapshot.cards.filter((card) => card.topicId === shownTopic.id) }
    : snapshot

  const empty = snapshot.cards.length === 0 && snapshot.spans.length === 0
  const tabs = <BoardTabs tab={tab} onChange={setTab} />

  if (tab === 'analytics') {
    return (
      <>
        {!readOnly && snapshot.settings.paused && <PausedBanner snapshot={snapshot} api={api} />}
        {tabs}
        <AnalyticsTab
          api={api}
          now={now}
          onOpenDay={(day) => {
            setBoardView({ day: day >= localDay(new Date(now)) ? null : day })
            setTab('board')
          }}
        />
      </>
    )
  }

  return (
    <>
      {!readOnly && snapshot.settings.paused && <PausedBanner snapshot={snapshot} api={api} />}
      {tabs}
      {empty && readOnly ? (
        <p className="border-b px-4 py-3 text-sm text-muted-foreground">Nothing tracked that day</p>
      ) : empty ? (
        <div className="border-b px-4 py-3 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">Nothing tracked yet today</p>
          <p>
            Your day fills in as you work: the apps you use, your branches, your agents and your
            asks. You can add a task now.
          </p>
        </div>
      ) : (
        <DayRibbon snapshot={snapshot} now={now} onLinkTime={readOnly ? undefined : linkTime} />
      )}
      <TopicBar
        snapshot={snapshot}
        shown={shownTopic}
        readOnly={readOnly}
        onShow={setTopicId}
        onRename={(topic, name) =>
          attempt('Could not rename the topic', () => api.renameTopic({ topicId: topic.id, name }))
        }
        onClose={(topic, closed) =>
          void attempt(closed ? 'Could not close the topic' : 'Could not open the topic', () =>
            api.closeTopic({ topicId: topic.id, closed })
          )
        }
        onMerge={(topic, into) =>
          void attempt('Could not merge the topics', () =>
            api.mergeTopic({ topicId: topic.id, intoId: into.id })
          )
        }
      />
      <div className="flex min-h-0 flex-1">
        <BoardColumns
          snapshot={shownCards}
          now={now}
          readOnly={readOnly}
          selectedId={selected?.id}
          onSelect={(cardId) => setSelectedId(cardId === selectedId ? undefined : cardId)}
          onMove={actions.onMove}
          onPlace={(card, place, beforeId) => void placeCard(card, place, beforeId)}
          onKeep={actions.onKeep}
          onNotMine={actions.onNotMine}
          onAlreadyDone={actions.onMarkDone}
          onSendToBottom={(card) =>
            void attempt('Could not move it to the bottom', () => api.sendToBottom(card.id))
          }
          onSetTopic={actions.onSetTopic}
          onNewTopic={(card) => {
            setSelectedId(card.id)
            setNaming((count) => count + 1)
          }}
          onShowTopic={setTopicId}
          onAdd={async (title) => {
            let added: Card | undefined
            const ok = await attempt('Could not add the task', async () => {
              added = await api.addCard({ title, column: 'today' })
            })
            if (added) setSelectedId(added.id)
            return ok
          }}
        />
        {selected && (
          <>
            <PaneDivider divider={detail.divider} label="Resize the card details" />
            <div {...detail.pane} className="shrink-0 bg-background">
              <CardDetail
                key={`${selected.id}:${naming}`}
                naming={naming > 0}
                snapshot={snapshot}
                card={selected}
                now={now}
                readOnly={readOnly}
                onClose={() => setSelectedId(undefined)}
                {...actions}
              />
            </div>
          </>
        )}
      </div>
    </>
  )
}

function PastDayBanner({ past }: { past: NonNullable<ViewedBoard['past']> }): React.JSX.Element {
  const skipped = past.result?.skipped.length ?? 0
  return (
    <div role="status" className="flex items-center gap-2 border-b bg-muted px-4 py-2 text-sm">
      <History className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex-1">
        {past.mode === 'replay'
          ? "This day's events, replayed with today's rules. It can't be changed."
          : "The board as it was saved that day. It can't be changed."}
        {skipped > 0 &&
          ` ${skipped} ${skipped === 1 ? 'change' : 'changes'} by you or the AI no longer fit any card, so they were left out.`}
      </span>
    </div>
  )
}

function PausedBanner({
  snapshot,
  api
}: {
  snapshot: BoardSnapshot
  api: BoardApi
}): React.JSX.Element {
  const since = snapshot.activity.state === 'paused' ? snapshot.activity.since : null
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b bg-warning-tint px-4 py-2 text-sm text-warning"
    >
      <CirclePause className="size-4 shrink-0" />
      <span className="flex-1">
        Tracking is paused{since ? ` since ${formatClock(since)}` : ''}. Nothing is recorded until
        you resume.
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => void attempt('Could not resume tracking', api.resume)}
      >
        Resume tracking
      </Button>
    </div>
  )
}

function BoardOff({ api }: { api: BoardApi }): React.JSX.Element {
  const navigate = useNavigate()
  return (
    <EmptyState
      icon={<PowerOff className="size-5 text-muted-foreground" />}
      title="The Board is off"
    >
      <p className="text-sm text-muted-foreground">
        It doesn&apos;t watch your apps, branches or agents while it is off.
      </p>
      <div className="mt-2 flex gap-1.5">
        <Button
          size="sm"
          onClick={() =>
            void attempt('Could not turn the Board on', () => api.setSettings({ enabled: true }))
          }
        >
          Turn it on
        </Button>
        <Button size="sm" variant="ghost" onClick={() => navigate({ id: 'settings' })}>
          Board settings
        </Button>
      </div>
    </EmptyState>
  )
}

function EmptyState({
  icon,
  title,
  children
}: {
  icon: React.ReactNode
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-1.5 p-10 text-center">
      {icon}
      <p className="text-base font-semibold">{title}</p>
      {children}
    </div>
  )
}

/** The Board's part of the title bar: the day, Claude's last update, and Add task. */
export function BoardTitle(): React.JSX.Element {
  const { snapshot, api } = useBoardSnapshot()
  const now = useBoardNow()
  const { day } = useBoardView()
  const past = !!snapshot && !!day && day < snapshot.date
  const ready = !past && snapshot?.health.state === 'ok' && snapshot.settings.enabled
  const reasoner = snapshot?.reasoner
  const checking = snapshot?.collectors.some((collector) => collector.busy) ?? false
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <h1 className="text-base font-bold">Board</h1>
      {snapshot && <DayPicker today={snapshot.date} />}
      <span className="flex-1" />
      {ready && reasoner && (
        <span
          className="truncate text-xs text-muted-foreground"
          title={reasoner.message ?? undefined}
        >
          {reasoner.ok
            ? `The AI last updated the board ${formatAgo(reasoner.at, now)}`
            : `The AI could not update the board ${formatAgo(reasoner.at, now)}`}
        </span>
      )}
      {ready && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              className="[-webkit-app-region:no-drag]"
              aria-label="Open Board events"
              onClick={() => void openBoardEvents(api)}
            >
              <Activity />
              Events
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Every event from the inputs, live, and what the Board thinks you&apos;re doing
          </TooltipContent>
        </Tooltip>
      )}
      {ready && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              className="[-webkit-app-region:no-drag]"
              aria-label={checking ? 'Checking for new data' : 'Check for new data now'}
              disabled={snapshot.settings.paused}
              onClick={() => void attempt('Could not check for new data', () => api.refresh(true))}
            >
              <RefreshCw className={checking ? 'animate-spin' : undefined} />
              {checking ? 'Checking…' : 'Refresh'}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {snapshot.settings.paused
              ? 'Tracking is paused'
              : 'Check GitHub, Slack and Jira now, then let the AI update the board'}
          </TooltipContent>
        </Tooltip>
      )}
      {ready && (
        <Button
          size="sm"
          variant="outline"
          className="[-webkit-app-region:no-drag]"
          onClick={requestAddTask}
        >
          <Plus />
          Add task
        </Button>
      )}
    </div>
  )
}
