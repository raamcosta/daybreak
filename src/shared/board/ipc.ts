import type { DaybreakApi } from '../ipc'
import type { PastDay } from './history'
import type { AnalyticsRequest, BoardAnalytics } from './analytics'
import type { ApplyAskRequest, AskProposal, AskRequest, AskResult } from './ask'
import type { BoardInspect, BoardInspectUpdate } from './inspect'
import type { LabelTime } from './labels'
import type { BoardSnapshot, Card, Topic } from './model'
import type {
  AddCardRequest,
  CardRequest,
  CloseTopicRequest,
  MergeTopicRequest,
  CreateTopicRequest,
  InspectRequest,
  LabelCardRequest,
  LabelTimeRequest,
  LinkRequest,
  LinkTimeRequest,
  SpanRef,
  OpenInHerdrRequest,
  OpenNewClaudeRequest,
  OpenNewClaudeResult,
  MoveCardRequest,
  PastDayRequest,
  PlaceCardRequest,
  RefreshRequest,
  RenameCardRequest,
  RenameTopicRequest,
  SetCardTopicRequest,
  UsageRequest
} from './requests'
import type { BoardSettings, BoardSettingsPatch } from './settings'
import type { BoardUsage } from './usage'

/**
 * The Board's IPC channels and events. They are spread into the app's single
 * list in `src/shared/ipc.ts`, so the preload bridge and browser mode carry
 * them with no other edits. Every name starts with `board:`.
 *
 * The renderer should use `boardApi()` below instead of raw `invoke`.
 *
 * Only type imports here: the preload loads this file and runs sandboxed,
 * where it can't load packages like zod.
 */

function channel<Request, Response>(): { request: Request; response: Response } {
  return {} as { request: Request; response: Response }
}

function event<Payload>(): { payload: Payload } {
  return {} as { payload: Payload }
}

/**
 * Card actions are mine, so each one locks the field it changes (see the
 * design: "Your edits win"). They answer once saved; the new snapshot comes
 * as `board:snapshot` right after.
 */
export const boardIpcChannels = {
  /** Everything for one day, `YYYY-MM-DD`. */
  'board:getSnapshot': channel<string, BoardSnapshot>(),
  /** A past day: replayed with today's rules, or as it was saved. Read only. */
  'board:pastDay': channel<PastDayRequest, PastDay>(),
  'board:moveCard': channel<MoveCardRequest, void>(),
  /** Moves the card there if needed and puts it just before `beforeId` (last when null). */
  'board:placeCard': channel<PlaceCardRequest, void>(),
  'board:renameCard': channel<RenameCardRequest, void>(),
  'board:linkCard': channel<LinkRequest, void>(),
  'board:unlinkCard': channel<LinkRequest, void>(),
  'board:linkTime': channel<LinkTimeRequest, void>(),
  'board:unlinkTime': channel<SpanRef, void>(),
  'board:markAway': channel<SpanRef, void>(),
  /** Brings up the herdr tab a link is open in, and the terminal. */
  'board:openInHerdr': channel<OpenInHerdrRequest, void>(),
  /** A new herdr pane with Claude for the card, its details typed in but not sent. */
  'board:openNewClaude': channel<OpenNewClaudeRequest, OpenNewClaudeResult>(),
  /** null takes the label off. */
  'board:labelCard': channel<LabelCardRequest, void>(),
  'board:markDone': channel<CardRequest, void>(),
  /** Puts the card last in its column or lane. */
  'board:sendToBottom': channel<CardRequest, void>(),
  /** A new ask is mine: it becomes a normal card. */
  'board:keepAsk': channel<CardRequest, void>(),
  /** "Not mine": the ask leaves the board. */
  'board:dismissAsk': channel<CardRequest, void>(),
  'board:addCard': channel<AddCardRequest, Card>(),
  /** A new topic, and the card to put in it, if any. */
  'board:createTopic': channel<CreateTopicRequest, Topic>(),
  'board:renameTopic': channel<RenameTopicRequest, void>(),
  /** Closes the topic, or opens it again. */
  'board:closeTopic': channel<CloseTopicRequest, void>(),
  /** The AI's plan for a change I ask for in my own words. Nothing changes yet. */
  'board:ask': channel<AskRequest, AskProposal>(),
  /** Applies all of a plan, or none of it. */
  'board:applyAsk': channel<ApplyAskRequest, AskResult>(),
  /** Moves all the topic's cards, done ones too, into another open topic, and closes it. */
  'board:mergeTopic': channel<MergeTopicRequest, void>(),
  /** Puts the card in a topic, or out of any (null). */
  'board:setCardTopic': channel<SetCardTopicRequest, void>(),
  /** Saves the changed fields; answers with the full settings. */
  'board:setSettings': channel<BoardSettingsPatch, BoardSettings>(),
  /** Pause tracking: every input stops until resume. */
  'board:pause': channel<void, void>(),
  'board:resume': channel<void, void>(),
  'board:refresh': channel<RefreshRequest, void>(),
  /** For the Board events window: the latest events and trail entries, and what the Board thinks now. */
  'board:inspect': channel<InspectRequest, BoardInspect>(),
  /** My time per card label over a range of days, longest first. Read only. */
  'board:labelTime': channel<LabelTimeRequest, LabelTime[]>(),
  /** What the Board's own Claude runs used, per day and kind, and the last day's runs. Read only. */
  'board:usage': channel<UsageRequest, BoardUsage>(),
  /** The Analytics tab: my time and agents' per label for each day of a range. Read only. */
  'board:analytics': channel<AnalyticsRequest, BoardAnalytics>(),
  /**
   * Opens the Board events window, or brings it to the front. `opened: false`
   * when the host has no windows (browser mode): the page opens it itself.
   */
  'board:openInspector': channel<void, { opened: boolean }>()
}

export const boardIpcEvents = {
  /** Today's snapshot, pushed when anything changes (at most every ~500 ms). */
  'board:snapshot': event<BoardSnapshot>(),
  /** New events, trail entries and thinking, while the Board events window is open. */
  'board:inspector': event<BoardInspectUpdate>()
}

/** The Board's side of `window.daybreak`, with plain method names. */
export interface BoardApi {
  getSnapshot(date: string): Promise<BoardSnapshot>
  pastDay(request: PastDayRequest): Promise<PastDay>
  /** Returns a function that removes the listener. */
  onSnapshot(callback: (snapshot: BoardSnapshot) => void): () => void
  moveCard(request: MoveCardRequest): Promise<void>
  placeCard(request: PlaceCardRequest): Promise<void>
  renameCard(request: RenameCardRequest): Promise<void>
  linkCard(request: LinkRequest): Promise<void>
  unlinkCard(request: LinkRequest): Promise<void>
  /** Puts a stretch of today's time on a card, or on a new card. */
  linkTime(request: LinkTimeRequest): Promise<void>
  unlinkTime(request: SpanRef): Promise<void>
  markAway(request: SpanRef): Promise<void>
  openInHerdr(request: OpenInHerdrRequest): Promise<void>
  openNewClaude(request: OpenNewClaudeRequest): Promise<OpenNewClaudeResult>
  labelCard(request: LabelCardRequest): Promise<void>
  markDone(cardId: string): Promise<void>
  sendToBottom(cardId: string): Promise<void>
  keepAsk(cardId: string): Promise<void>
  dismissAsk(cardId: string): Promise<void>
  addCard(request: AddCardRequest): Promise<Card>
  createTopic(request: CreateTopicRequest): Promise<Topic>
  renameTopic(request: RenameTopicRequest): Promise<void>
  closeTopic(request: CloseTopicRequest): Promise<void>
  mergeTopic(request: MergeTopicRequest): Promise<void>
  ask(request: AskRequest): Promise<AskProposal>
  applyAsk(request: ApplyAskRequest): Promise<AskResult>
  setCardTopic(request: SetCardTopicRequest): Promise<void>
  setSettings(patch: BoardSettingsPatch): Promise<BoardSettings>
  pause(): Promise<void>
  resume(): Promise<void>
  /** Asks the polled inputs to check now: all of them with `force`, else those that last checked 2 min ago or more. */
  refresh(force: boolean): Promise<void>
  inspect(limit: number): Promise<BoardInspect>
  labelTime(request: LabelTimeRequest): Promise<LabelTime[]>
  usage(request: UsageRequest): Promise<BoardUsage>
  analytics(request: AnalyticsRequest): Promise<BoardAnalytics>
  /** Returns a function that removes the listener. */
  onInspector(callback: (update: BoardInspectUpdate) => void): () => void
  openInspector(): Promise<{ opened: boolean }>
}

/** Wraps `window.daybreak` (Electron or browser mode) as a `BoardApi`. */
export function boardApi(daybreak: DaybreakApi): BoardApi {
  return {
    getSnapshot: (date) => daybreak.invoke('board:getSnapshot', date),
    pastDay: (request) => daybreak.invoke('board:pastDay', request),
    onSnapshot: (callback) => daybreak.on('board:snapshot', callback),
    moveCard: (request) => daybreak.invoke('board:moveCard', request),
    placeCard: (request) => daybreak.invoke('board:placeCard', request),
    renameCard: (request) => daybreak.invoke('board:renameCard', request),
    linkCard: (request) => daybreak.invoke('board:linkCard', request),
    unlinkCard: (request) => daybreak.invoke('board:unlinkCard', request),
    linkTime: (request) => daybreak.invoke('board:linkTime', request),
    unlinkTime: (request) => daybreak.invoke('board:unlinkTime', request),
    markAway: (request) => daybreak.invoke('board:markAway', request),
    openInHerdr: (request) => daybreak.invoke('board:openInHerdr', request),
    openNewClaude: (request) => daybreak.invoke('board:openNewClaude', request),
    labelCard: (request) => daybreak.invoke('board:labelCard', request),
    markDone: (cardId) => daybreak.invoke('board:markDone', { cardId }),
    sendToBottom: (cardId) => daybreak.invoke('board:sendToBottom', { cardId }),
    keepAsk: (cardId) => daybreak.invoke('board:keepAsk', { cardId }),
    dismissAsk: (cardId) => daybreak.invoke('board:dismissAsk', { cardId }),
    addCard: (request) => daybreak.invoke('board:addCard', request),
    createTopic: (request) => daybreak.invoke('board:createTopic', request),
    renameTopic: (request) => daybreak.invoke('board:renameTopic', request),
    closeTopic: (request) => daybreak.invoke('board:closeTopic', request),
    mergeTopic: (request) => daybreak.invoke('board:mergeTopic', request),
    ask: (request) => daybreak.invoke('board:ask', request),
    applyAsk: (request) => daybreak.invoke('board:applyAsk', request),
    setCardTopic: (request) => daybreak.invoke('board:setCardTopic', request),
    setSettings: (patch) => daybreak.invoke('board:setSettings', patch),
    pause: () => daybreak.invoke('board:pause'),
    resume: () => daybreak.invoke('board:resume'),
    refresh: (force) => daybreak.invoke('board:refresh', { force }),
    inspect: (limit) => daybreak.invoke('board:inspect', { limit }),
    labelTime: (request) => daybreak.invoke('board:labelTime', request),
    usage: (request) => daybreak.invoke('board:usage', request),
    analytics: (request) => daybreak.invoke('board:analytics', request),
    onInspector: (callback) => daybreak.on('board:inspector', callback),
    openInspector: () => daybreak.invoke('board:openInspector')
  }
}
