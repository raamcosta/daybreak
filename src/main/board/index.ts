import { randomUUID } from 'node:crypto'
import {
  BoardEventInput,
  DEFAULT_BOARD_SETTINGS,
  ReasonerRun,
  boardDay,
  dayRange,
  linkKey,
  parseKey,
  type BoardEvent,
  type DecisionChange,
  type Span,
  type Topic,
  type TopicDecisionOp,
  type PastDay,
  type BoardHealth,
  type BoardInspect,
  type BoardSettings,
  type BoardSnapshot,
  type CollectorStatus,
  type HerdrPaneInfo
} from '@shared/board'
import type { IpcMainLike } from '../ipc'
import type { BoardActions } from './actions'
import { ActivityState, type PowerSource } from './activity'
import { Agenda } from './agenda'
import { analyticsFromStore } from './analytics/source'
import { defaultEngine } from './engine'
import type { PollHost } from './collectors/poller'
import { BoardHistory, dayRecordOf, type PastDayRequestFull } from './history'
import { backfillDecisions } from './history/backfill'
import { applyTopicChange } from './history/topics'
import { applyAway, applyYours } from './history/yours'
import { registerBoardIpc } from './ipc'
import { cardDraft } from './cardDraft'
import { hostOf, linkInfos, paneOf, withHerdrNow } from './links'
import { resumePlace } from './resume'
import { REASONER_RUN_KEY, buildSnapshot } from './snapshot'
import { BoardStore, dayExport, writeDayFile, type ChangeResult } from './store'
import {
  consoleLogger,
  systemClock,
  type Clock,
  type Collector,
  type CollectorContext,
  type Engine,
  type EngineFactory,
  type InspectorHost,
  type Logger
} from './types'

export type { BoardActions } from './actions'
export { ActivityState, IDLE_CHECK_MS, type PowerEventName, type PowerSource } from './activity'
export { defaultCollectors, collectorFactories, type CollectorEnv } from './collectors'
export { herdrBackendLink, type HerdrBackendLink } from './collectors/herdr'
export { t3ProjectsLink, type T3ProjectsLink } from './collectors/t3'
export { boardEngine, defaultEngine, noopEngine, type EngineOptions } from './engine'
export { buildSnapshot, REASONER_RUN_KEY } from './snapshot'
export * from './store'
export * from './types'

/** How long after a change the new snapshot is pushed, so a burst of events sends one. */
export const PUSH_DEBOUNCE_MS = 500
/** How often today's `days/<date>.json` is written and old events are cleaned up. */
export const UPKEEP_MS = 10 * 60 * 1000
/** How long after a change today's saved board is written again. */
export const DAY_RECORD_DEBOUNCE_MS = 60 * 1000
/** A write still due this long after its day ended goes to that day; later, it is dropped. */
const DAY_RECORD_LATE_MS = 5 * 60 * 1000
/** Opening the Board only asks inputs that last checked this long ago or more. */
export const REFRESH_MIN_AGE_MS = 2 * 60 * 1000
/** At most this many new trail entries go in one Board events update. */
const INSPECT_TRAIL_PUSH = 200
/** After a refresh, the reasoner runs without its usual wait for this long, so new asks show up. */
export const REFRESH_HURRY_MS = 5 * 60 * 1000

export interface BoardDeps {
  ipc: IpcMainLike
  /** Pushes today's snapshot to the page. */
  push(snapshot: BoardSnapshot): void
  /** e.g. `<userData>/board`. Never the real one in tests or the browser-mode demo. */
  dataDir: string
  /** null: no power events or idle time (browser mode). */
  power: PowerSource | null
  collectors: Collector[]
  /** Unset: `defaultEngine`. */
  engine?: EngineFactory
  /** The Board events window. Unset: no updates are made for it. */
  inspector?: InspectorHost
  /** Where the Board's Claude runs report what they used. Unset: nothing is stored. */
  polls?: PollHost
  /** Brings up a herdr tab and the terminal. Unset: links can't open herdr. */
  openHerdrTab?: (tab: { workspaceId: string; tabId: string }) => Promise<void>
  /** A new herdr pane running Claude with a draft in its input. Unset: cards can't open one. */
  openClaudePane?: (options: {
    /** null: a new workspace named `workspaceLabel`. */
    workspaceId: string | null
    workspaceLabel?: string
    /** Beside this tab's panes; null: a new tab named `tabName`. */
    tabId: string | null
    tabName: string
    paneName?: string | null
    cwd: string
    /** Unset: nothing is typed. */
    draft?: string
    /** A Claude Code session to resume instead of a new one. */
    resume?: string
  }) => Promise<{
    workspaceId: string
    tabId: string
    paneId: string
    sessionId: string | null
  }>
  /** Whether Claude Code still keeps a session, so a closed one can be resumed. Unset: none can. */
  sessionKept?: (sessionId: string) => boolean
  /** Unset: the system clock. */
  clock?: Clock
  log?: Logger
}

/** The parts of `BoardDeps` that differ between Electron, browser mode and the demo. */
export type BoardHost = Omit<BoardDeps, 'ipc' | 'push'>

export interface Board {
  /** Opens the store and starts the inputs and the engine. Never rejects: a failure shows as `health: error`. */
  start(): Promise<void>
  /** Stops everything and closes the store. Resolves once the last day file is written; never rejects. */
  stop(): Promise<void>
  snapshot(date: string): BoardSnapshot
  /**
   * A past day's board and timeline: replayed with today's rules (`replay`,
   * optionally at a time of that day) or as it was saved (`saved`). Read only.
   */
  pastDay(request: PastDayRequestFull): Promise<PastDay>
  actions: BoardActions
}

/**
 * Builds the Board and registers its `board:` IPC handlers at once (so the
 * page can always ask for a snapshot), but opens nothing until `start()`.
 */
export function createBoard(deps: BoardDeps): Board {
  const clock = deps.clock ?? systemClock
  const log = deps.log ?? consoleLogger()
  const makeEngine = deps.engine ?? defaultEngine

  let store: BoardStore | null = null
  let stopRecording: (() => void) | undefined
  let activity: ActivityState | null = null
  // The activity tracker reads it, so it is fed as events are stored, not when the engine gets them.
  const agenda = new Agenda()
  let engine: Engine | null = null
  let health: BoardHealth = { state: 'starting', message: null }
  // Kept in memory: every event checks it, and the store is the only writer.
  let settings: BoardSettings = DEFAULT_BOARD_SETTINGS
  let inputsOn = false
  let stopped = false
  let upkeepTimer: unknown
  let pushTimer: unknown
  let recordTimer: unknown
  let recordFor: string | null = null
  let lastUpkeepDay: string | null = null
  let pending: BoardEvent[] = []
  let flushQueued = false
  let engineQueue: Promise<void> = Promise.resolve()
  let dayFileQueue: Promise<void> = Promise.resolve()
  const settingsListeners = new Set<(settings: BoardSettings) => void>()
  const failed = new Map<string, string>()
  // For the Board events window: what it hasn't seen yet.
  let inspectEvents: BoardEvent[] = []
  let inspectTrailSeq = 0
  // No page has asked yet: in browser mode the host can't tell whether one is open.
  let inspected = false
  const inspecting = (): boolean => inspected && (deps.inspector?.active() ?? false)

  const today = (): string => boardDay(clock.now())

  const collectorStatuses = (): CollectorStatus[] =>
    deps.collectors.map((collector) => {
      const error = failed.get(collector.id)
      if (error) return { ...offStatus(collector), state: 'error', message: error }
      if (!inputsOn) return offStatus(collector)
      try {
        return collector.status()
      } catch (cause) {
        return { ...offStatus(collector), state: 'error', message: errorText(cause) }
      }
    })

  const snapshot = (date: string): BoardSnapshot =>
    buildSnapshot({
      store,
      day: date,
      now: clock.now(),
      health,
      activity,
      collectors: collectorStatuses(),
      panes: date === today() ? (engine?.panes?.() ?? []) : [],
      sessionKept: date === today() && deps.openClaudePane ? deps.sessionKept : undefined
    })

  const pushNow = (): void => {
    if (pushTimer !== undefined) clock.clearTimeout(pushTimer)
    pushTimer = undefined
    if (stopped) return
    try {
      deps.push(snapshot(today()))
    } catch (error) {
      log.error('Could not push the snapshot', error)
    }
    pushInspector()
    scheduleRecord()
  }

  const saveRecord = (ready: BoardStore, day: string): void => {
    const end = dayRange(day).end
    // Moves made the next morning must not land in the day before.
    if (clock.now() >= end + DAY_RECORD_LATE_MS) return
    try {
      ready.saveDayRecord(dayRecordOf(ready, day, Math.min(clock.now(), end - 1)))
    } catch (error) {
      log.error(`Could not save the board of ${day}`, error)
    }
  }

  const scheduleRecord = (): void => {
    if (stopped || !store || recordTimer !== undefined) return
    recordFor = today()
    recordTimer = clock.setTimeout(() => {
      recordTimer = undefined
      if (store && recordFor) saveRecord(store, recordFor)
    }, DAY_RECORD_DEBOUNCE_MS)
  }

  const inspectState = (events: BoardEvent[], trailLimit: number): BoardInspect => {
    const ready = store
    const trail = ready ? ready.trailAfter(inspectTrailSeq, trailLimit) : []
    const last = trail.at(-1)
    if (last) inspectTrailSeq = last.seq
    return {
      events,
      trail: trail.map((row) => row.entry),
      thinking: engine?.inspect?.() ?? null,
      reasoner: ready?.getMeta(REASONER_RUN_KEY, ReasonerRun) ?? null
    }
  }

  const pushInspector = (): void => {
    const inspector = deps.inspector
    if (!inspector || !inspecting()) {
      inspectEvents = []
      return
    }
    try {
      const events = inspectEvents
      inspectEvents = []
      inspector.push(inspectState(events, INSPECT_TRAIL_PUSH))
    } catch (error) {
      log.error('Could not update the Board events window', error)
    }
  }

  const changed = (): void => {
    if (stopped || pushTimer !== undefined) return
    pushTimer = clock.setTimeout(pushNow, PUSH_DEBOUNCE_MS)
  }

  const flush = (): void => {
    flushQueued = false
    const batch = pending
    pending = []
    if (batch.length === 0 || !engine) return
    const current = engine
    engineQueue = engineQueue
      .then(() => current.handle(batch))
      .catch((error: unknown) => log.error('The engine failed on a batch of events', error))
      .then(changed)
  }

  const emit = (input: BoardEventInput): void => {
    if (!store || stopped) return
    const parsed = BoardEventInput.safeParse(input)
    if (!parsed.success) {
      log.warn(`Dropped a bad event: ${parsed.error.message}`)
      return
    }
    const tracking = settings.enabled && !settings.paused
    if (!tracking && parsed.data.source !== 'power' && parsed.data.source !== 'you') return
    const event: BoardEvent = {
      ...parsed.data,
      id: parsed.data.id ?? randomUUID(),
      ts: parsed.data.ts ?? clock.now()
    }
    try {
      const stored = store.appendEvents([event])
      for (const each of stored) agenda.apply(each)
      pending.push(...stored)
      if (inspecting()) inspectEvents.push(...stored)
    } catch (error) {
      log.error('Could not store an event', error)
      return
    }
    if (!flushQueued && pending.length > 0) {
      flushQueued = true
      queueMicrotask(flush)
    }
    changed()
  }

  const collectorContext = (collector: Collector): CollectorContext => {
    const own = childLogger(log, collector.id)
    return {
      emit,
      activity: mustActivity(),
      settings: () => settings,
      onSettingsChange: (listener) => {
        settingsListeners.add(listener)
        return () => settingsListeners.delete(listener)
      },
      updateSettings: (patch) => actions.setSettings(patch),
      statusChanged: changed,
      openCardLinks: () => [...new Set(store?.openCards().flatMap((card) => card.links) ?? [])],
      log: own,
      clock
    }
  }

  const mustStore = (): BoardStore => {
    if (!store) throw new Error(`The Board is not running (${health.message ?? health.state})`)
    return store
  }

  const mustActivity = (): ActivityState => {
    if (!activity) throw new Error('The Board is not running')
    return activity
  }

  const startInputs = async (): Promise<void> => {
    if (inputsOn || stopped) return
    inputsOn = true
    const ready = mustStore()
    activity?.start()
    engine = makeEngine({
      store: ready,
      activity: mustActivity(),
      settings: () => settings,
      onSettingsChange: (listener) => {
        settingsListeners.add(listener)
        return () => settingsListeners.delete(listener)
      },
      changed,
      log: childLogger(log, 'engine'),
      clock
    })
    await Promise.all(
      deps.collectors.map(async (collector) => {
        failed.delete(collector.id)
        try {
          await collector.start(collectorContext(collector))
        } catch (error) {
          log.error(`The ${collector.label} input could not start`, error)
          failed.set(collector.id, errorText(error))
        }
      })
    )
    changed()
  }

  /** Never rejects: a failure shows as `health: error`. */
  const startInputsOrReport = async (): Promise<void> => {
    try {
      await startInputs()
    } catch (error) {
      health = { state: 'error', message: errorText(error) }
      log.error('Could not start the inputs', error)
    }
  }

  const stopInputs = (): void => {
    if (!inputsOn) return
    inputsOn = false
    for (const collector of deps.collectors) {
      try {
        collector.stop()
      } catch (error) {
        log.error(`The ${collector.label} input did not stop cleanly`, error)
      }
    }
    activity?.stop()
    engine?.stop()
    engine = null
  }

  const upkeep = (): void => {
    const ready = store
    if (!ready) return
    try {
      const removed = ready.cleanup()
      if (removed > 0) log.info(`Removed ${removed} events older than the retention`)
    } catch (error) {
      log.error('Could not clean up old events', error)
    }
    const day = today()
    const days = lastUpkeepDay && lastUpkeepDay !== day ? [lastUpkeepDay, day] : [day]
    lastUpkeepDay = day
    for (const each of days) saveDay(ready, each)
  }

  // Read now, written in order: an older write can't land after a newer one.
  const saveDay = (ready: BoardStore, day: string): void => {
    let content: Record<string, unknown>
    try {
      content = dayExport(ready, day, clock.now())
    } catch (error) {
      log.error(`Could not read the day ${day}`, error)
      return
    }
    dayFileQueue = dayFileQueue
      .then(() => writeDayFile(ready.dataDir, day, content))
      .then(
        () => {},
        (error: unknown) => log.error(`Could not write the day file for ${day}`, error)
      )
  }

  const applySettings = (before: BoardSettings, after: BoardSettings): void => {
    activity?.setPaused(after.paused)
    if (before.enabled !== after.enabled) {
      if (after.enabled) {
        health = { state: 'ok', message: null }
        void startInputsOrReport().then(pushNow)
      } else {
        stopInputs()
        health = { state: 'off', message: 'The Board is turned off in its settings' }
      }
    }
    for (const listener of [...settingsListeners]) {
      try {
        listener(after)
      } catch (error) {
        log.error('A settings listener failed', error)
      }
    }
  }

  /** Mine, so it always applies; a missing card is an error for the page. */
  const mine = (result: ChangeResult): void => {
    if (!result.ok) throw new Error(`Could not change the card (${result.refused})`)
    pushNow()
  }

  /**
   * A stretch of my own time today that has ended. The one still going is
   * given a card again on each switch, so a change to it would not hold.
   */
  const endedSpanToday = (spanId: string): Span & { end: number } => {
    const span = mustStore().getSpan(spanId)
    if (!span || span.kind !== 'me') throw new Error('That is not time of mine')
    if (boardDay(span.start) !== boardDay(clock.now()))
      throw new Error('Only time from today can change')
    if (span.end === null) throw new Error('That time is still going')
    return { ...span, end: span.end }
  }

  /** Applies my change and logs it, so a replay of today can do it again. */
  const decide = (cardId: string, change: DecisionChange): ChangeResult => {
    const ready = mustStore()
    return ready.transaction(() => {
      const links = ready.getCard(cardId)?.links ?? []
      const result = applyYours(ready, cardId, change)
      if (result.ok) {
        ready.recordDecision({
          ts: clock.now(),
          actor: 'you',
          cardId,
          links: change.op === 'create' ? result.card.links : links,
          change
        })
      }
      return result
    })
  }

  /** Sessions being resumed now: herdr takes seconds to show the new pane, so a second click would open a second one. */
  const resuming = new Set<string>()

  /** Opens a closed Claude session again where it ran, as near as herdr still has it. */
  const resumeSession = async (
    ready: BoardStore,
    key: string,
    sessionId: string,
    panes: HerdrPaneInfo[]
  ): Promise<void> => {
    if (!deps.openClaudePane) throw new Error('This app can not open herdr')
    if (!deps.sessionKept?.(sessionId)) {
      throw new Error('Claude Code no longer keeps this session, so it can not be resumed')
    }
    const place = resumePlace(ready, sessionId, panes)
    if (!place) throw new Error('The board never saw where this session ran')
    if (resuming.has(sessionId)) return
    resuming.add(sessionId)
    const opened = await deps
      .openClaudePane({ ...place, resume: sessionId })
      .finally(() => resuming.delete(sessionId))
    // Claude Code may give a resumed session a new id; the cards then follow that one too.
    if (!opened.sessionId || opened.sessionId === sessionId) return
    const keys = [linkKey.claudeSession(opened.sessionId)]
    // The session is open either way, so a card that refuses the link (locked) is no error.
    for (const card of ready.cardsWithKey(key)) decide(card.id, { op: 'link', keys, spans: [] })
    pushNow()
  }

  /** A change to a topic itself, mine: applied and logged under the topic's id. */
  const decideTopic = (
    topicId: string,
    change: Extract<DecisionChange, { op: TopicDecisionOp }>
  ): Topic => {
    const ready = mustStore()
    const result = ready.transaction(() => {
      const applied = applyTopicChange(ready, topicId, change, {
        actor: 'you',
        reason: 'You changed the topic'
      })
      if (applied.ok) {
        ready.recordDecision({ ts: clock.now(), actor: 'you', cardId: topicId, links: [], change })
      }
      return applied
    })
    if (!result.ok) throw new Error(`Could not change the topic (${result.refused})`)
    pushNow()
    return result.topic
  }

  const history = new BoardHistory({
    store: () => store,
    settings: () => settings,
    now: () => clock.now(),
    log: childLogger(log, 'history'),
    pause: () => new Promise((resolve) => setImmediate(resolve))
  })

  /** A past day, with its herdr links as herdr is now, so they open what is open or resume what is not. */
  const pastDay = async (request: PastDayRequestFull): Promise<PastDay> => {
    const day = await history.pastDay(request)
    const record = day.record
    if (!record) return day
    const kept = deps.openClaudePane ? deps.sessionKept : undefined
    const before = record.links ?? []
    const links = withHerdrNow(before, record.cards, engine?.panes?.() ?? [], kept)
    return links === before ? day : { ...day, record: { ...record, links } }
  }

  const actions: BoardActions = {
    snapshot,
    pastDay,
    moveCard: ({ cardId, column, lane }) => {
      const result = decide(cardId, { op: 'move', column, lane })
      if (result.ok && result.card.lane === 'focused') engine?.focused(cardId)
      mine(result)
    },
    placeCard: ({ cardId, column, lane, beforeId }) => {
      if (column === 'in_progress' && lane === 'focused') {
        actions.moveCard({ cardId, column, lane })
        return
      }
      const beforeLinks = beforeId ? (mustStore().getCard(beforeId)?.links ?? []) : []
      mine(decide(cardId, { op: 'place', column, lane, beforeId, beforeLinks }))
    },
    renameCard: ({ cardId, title }) => mine(decide(cardId, { op: 'rename', title: title.trim() })),
    linkCard: ({ cardId, key }) => mine(decide(cardId, { op: 'link', keys: [key], spans: [] })),
    unlinkCard: ({ cardId, key }) => mine(decide(cardId, { op: 'unlink', keys: [key], spans: [] })),
    linkTime: (request) => {
      const ready = mustStore()
      const now = clock.now()
      const span = ready.getSpan(request.spanId)
      if (!span || span.kind !== 'me') throw new Error('That time can not go on a card')
      if (boardDay(span.start) !== boardDay(now)) throw new Error('Only time from today can move')
      const cardId =
        'cardId' in request ? request.cardId : actions.addCard({ title: request.title }).id
      // The open span has no end yet; now is where it ends so far.
      const stretch = { start: span.start, end: span.end ?? now }
      mine(decide(cardId, { op: 'link', keys: [], spans: [stretch] }))
    },
    unlinkTime: ({ spanId }) => {
      const span = endedSpanToday(spanId)
      if (!span.cardId) throw new Error('That time is on no card')
      mine(decide(span.cardId, { op: 'unlink', keys: [], spans: [span] }))
    },
    markAway: ({ spanId }) => {
      const span = endedSpanToday(spanId)
      const ready = mustStore()
      const change = { op: 'away' as const, spans: [{ start: span.start, end: span.end }] }
      ready.transaction(() => {
        if (applyAway(ready, change) === 0) throw new Error('None of my time was there')
        // About no card, so the decision's card id is empty.
        ready.recordDecision({ ts: clock.now(), actor: 'you', cardId: '', links: [], change })
      })
      pushNow()
    },
    labelCard: ({ cardId, label }) => mine(decide(cardId, { op: 'label', label })),
    markDone: (cardId) => mine(decide(cardId, { op: 'done' })),
    sendToBottom: (cardId) => mine(decide(cardId, { op: 'bottom' })),
    keepAsk: (cardId) => mine(decide(cardId, { op: 'keep' })),
    dismissAsk: (cardId) => mine(decide(cardId, { op: 'dismiss' })),
    mergeCard: ({ cardId, intoId }) => {
      const into = mustStore().getCard(intoId)
      mine(decide(cardId, { op: 'merge', intoId, intoLinks: into?.links ?? [] }))
    },
    addCard: (request) => {
      const result = decide(randomUUID(), {
        op: 'create',
        title: request.title.trim(),
        column: request.column ?? 'today',
        lane: request.lane ?? null,
        isAsk: false,
        label: null
      })
      if (!result.ok) throw new Error(`Could not add the card (${result.refused})`)
      if (result.card.lane === 'focused') engine?.focused(result.card.id)
      pushNow()
      return result.card
    },
    createTopic: ({ name, cardId }) => {
      const topic = decideTopic(randomUUID(), { op: 'topicCreate', name: name.trim() })
      if (cardId) mine(decide(cardId, { op: 'topic', topicId: topic.id }))
      return topic
    },
    renameTopic: ({ topicId, name }) => {
      decideTopic(topicId, { op: 'topicRename', name: name.trim() })
    },
    closeTopic: ({ topicId, closed }) => {
      decideTopic(topicId, { op: closed ? 'topicClose' : 'topicReopen' })
    },
    openInHerdr: async ({ key }) => {
      const panes = engine?.panes?.() ?? []
      const parsedKey = parseKey(key)
      const session =
        parsedKey?.kind === 'claude-session'
          ? mustStore().eventsWithField('claude', 'session', 'sessionId', parsedKey.value, 1)[0]
          : undefined
      const pane = paneOf(key, panes, hostOf(session ?? null))
      if (pane) {
        if (!deps.openHerdrTab) throw new Error('This app can not open herdr')
        await deps.openHerdrTab({ workspaceId: pane.workspaceId, tabId: pane.tabId })
        return
      }
      if (parsedKey?.kind !== 'claude-session')
        throw new Error('That pane is not open in herdr now')
      await resumeSession(mustStore(), key, parsedKey.value, panes)
    },
    openNewClaude: async ({ cardId }) => {
      const ready = mustStore()
      const card = ready.getCard(cardId)
      if (!card) throw new Error('That card is not on the board any more')
      if (!engine?.placeNow || !engine.panes) throw new Error('Turn the Board on first')
      if (!deps.openClaudePane) throw new Error('This app can not open herdr')
      const place = engine.placeOf?.(cardId) ?? (await engine.placeNow(cardId))
      const panes = engine.panes()
      const opened = await deps.openClaudePane({
        ...place,
        tabName: card.title,
        draft: cardDraft(ready, card, linkInfos(ready, [card], panes))
      })
      const keys = [
        linkKey.herdrPane(opened.paneId),
        ...(opened.sessionId ? [linkKey.claudeSession(opened.sessionId)] : [])
      ]
      mine(decide(cardId, { op: 'link', keys, spans: [] }))
      const known = panes.find((pane) => pane.workspaceId === place.workspaceId)
      const tab = place.tabId ? panes.find((pane) => pane.tabId === place.tabId) : null
      return {
        workspace: known?.workspaceLabel ?? null,
        tab: place.tabId ? (tab?.tabLabel ?? null) : card.title
      }
    },
    ask: async ({ cardId, text }) => {
      if (!engine?.ask) throw new Error('The AI is not running: turn the Board on first')
      return engine.ask({ cardId: cardId ?? null, text })
    },
    applyAsk: ({ id }) => {
      if (!engine?.applyAsk) throw new Error('The AI is not running: turn the Board on first')
      const result = engine.applyAsk(id)
      if (result.ok) pushNow()
      return result
    },
    mergeTopic: ({ topicId, intoId }) => {
      const ready = mustStore()
      const [from, into] = [topicId, intoId].map((id) => ready.topicsById([id])[0])
      if (!from || !into || from.id === into.id || into.closedAt !== null) {
        throw new Error('Could not merge the topics: pick another open topic')
      }
      // One step: a merge that stops halfway would leave cards split over both topics.
      ready.transaction(() => {
        for (const cardId of ready.topicCardIds(topicId)) {
          mine(decide(cardId, { op: 'topic', topicId: intoId }))
        }
        if (from.closedAt === null) decideTopic(topicId, { op: 'topicClose' })
      })
    },
    setCardTopic: ({ cardId, topicId }) => mine(decide(cardId, { op: 'topic', topicId })),
    inspect: (limit) => {
      inspected = true
      const events = store ? store.latestEventsSince(0, limit) : []
      inspectEvents = []
      inspectTrailSeq = 0
      return inspectState(events, limit)
    },
    labelTime: ({ from, to }) =>
      store ? store.labelTime(dayRange(from).start, dayRange(to).end, clock.now()) : [],
    usage: ({ from, to }) =>
      store
        ? {
            totals: store.claudeUse(from, to),
            runs: store.claudeRuns(dayRange(to).start, dayRange(to).end)
          }
        : { totals: [], runs: [] },
    analytics: (request) => analyticsFromStore(store, request, clock.now()),
    openInspector: () => ({ opened: deps.inspector?.open() ?? false }),
    refresh: (force) => {
      if (!inputsOn || !settings.enabled || settings.paused) return
      const minAge = force ? 0 : REFRESH_MIN_AGE_MS
      let started = false
      for (const collector of deps.collectors) {
        try {
          if (collector.checkNow?.(minAge)) started = true
        } catch (error) {
          log.error(`The ${collector.label} input could not refresh`, error)
        }
      }
      if (started || force) engine?.hurry(clock.now() + REFRESH_HURRY_MS)
      changed()
    },
    setSettings: (patch) => {
      const before = settings
      const after = mustStore().updateSettings(patch)
      settings = after
      applySettings(before, after)
      pushNow()
      return after
    }
  }

  registerBoardIpc(deps.ipc, actions)

  return {
    snapshot,
    pastDay,
    actions,
    async start() {
      if (store || stopped) return
      try {
        store = BoardStore.open(deps.dataDir, () => clock.now())
      } catch (error) {
        health = {
          state: 'error',
          message: `Could not open the Board's database: ${errorText(error)}`
        }
        log.error('Could not open the database', error)
        pushNow()
        return
      }
      settings = store.settings()
      try {
        const filled = backfillDecisions(store)
        if (filled.added > 0) {
          log.info(`Read ${filled.added} of your past card changes back from the trail`)
          history.forget()
        }
      } catch (error) {
        log.error('Could not read your past card changes back from the trail', error)
      }
      stopRecording = deps.polls?.onRun((record) => {
        try {
          store?.recordClaudeRun(record)
        } catch (error) {
          log.error('Could not store a Claude run', error)
        }
      })
      const latestAgenda = store.latestEvent(
        'calendar',
        'agenda',
        dayRange(boardDay(clock.now())).start
      )
      if (latestAgenda) agenda.apply(latestAgenda)
      activity = new ActivityState({
        power: deps.power,
        clock,
        awayMinutes: () => settings.awayMinutes,
        paused: settings.paused,
        meetingAt: (at) => agenda.meetingAt(at)
      })
      activity.onChange((change) =>
        emit({
          source: 'power',
          kind: change.state,
          ts: change.since,
          payload: {
            reason: change.reason,
            ...(change.meeting
              ? { meeting: { title: change.meeting.title, key: change.meeting.key } }
              : {})
          },
          keys: []
        })
      )
      activity.onInputChange((change) =>
        emit({
          source: 'power',
          kind: change.idle ? 'idle' : 'input',
          ts: change.since,
          payload: { reason: change.idle ? 'no input for a minute' : 'input again' },
          keys: []
        })
      )
      upkeep()
      upkeepTimer = clock.setInterval(upkeep, UPKEEP_MS)
      if (settings.enabled) {
        health = { state: 'ok', message: null }
        await startInputsOrReport()
      } else {
        health = { state: 'off', message: 'The Board is turned off in its settings' }
      }
      pushNow()
    },
    stop() {
      if (stopped) return dayFileQueue
      stopInputs()
      stopRecording?.()
      stopped = true
      history.stop()
      if (upkeepTimer !== undefined) clock.clearInterval(upkeepTimer)
      if (pushTimer !== undefined) clock.clearTimeout(pushTimer)
      if (recordTimer !== undefined) clock.clearTimeout(recordTimer)
      const ready = store
      store = null
      if (!ready) return dayFileQueue
      if (recordTimer !== undefined && recordFor && recordFor !== today())
        saveRecord(ready, recordFor)
      saveRecord(ready, today())
      saveDay(ready, today())
      ready.close()
      return dayFileQueue
    }
  }
}

function offStatus(collector: Collector): CollectorStatus {
  return {
    id: collector.id,
    label: collector.label,
    mode: collector.mode,
    state: 'off',
    lastEventAt: null,
    lastPollAt: null,
    message: null
  }
}

function childLogger(parent: Logger, name: string): Logger {
  const prefix = (message: string): string => `${name}: ${message}`
  return {
    info: (message) => parent.info(prefix(message)),
    warn: (message, error) => parent.warn(prefix(message), error),
    error: (message, error) => parent.error(prefix(message), error)
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
