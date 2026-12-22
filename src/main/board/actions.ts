import type {
  AddCardRequest,
  ApplyAskRequest,
  AskProposal,
  AskRequest,
  AskResult,
  AnalyticsRequest,
  BoardAnalytics,
  BoardInspect,
  BoardSettings,
  BoardSettingsPatch,
  BoardSnapshot,
  Card,
  CloseTopicRequest,
  MergeCardRequest,
  MergeTopicRequest,
  CreateTopicRequest,
  LabelCardRequest,
  LabelTime,
  LabelTimeRequest,
  LinkRequest,
  LinkTimeRequest,
  SpanRef,
  OpenInHerdrRequest,
  OpenNewClaudeRequest,
  OpenNewClaudeResult,
  MoveCardRequest,
  PlaceCardRequest,
  RenameCardRequest,
  RenameTopicRequest,
  SetCardTopicRequest,
  Topic,
  BoardUsage,
  PastDay,
  PastDayRequest,
  UsageRequest
} from '@shared/board'

/**
 * What I can do from the Board screen. Each card action is mine (`you`), so
 * it locks the field it changes. They throw when the card does not exist or
 * the Board is not running.
 */
export interface BoardActions {
  snapshot(date: string): BoardSnapshot
  /** A past day, replayed with today's rules or as it was saved. Read only. */
  pastDay(request: PastDayRequest): Promise<PastDay>
  moveCard(request: MoveCardRequest): void
  /** Into Focused it is a plain move: Focused holds one card, so its spot does not matter. */
  placeCard(request: PlaceCardRequest): void
  renameCard(request: RenameCardRequest): void
  linkCard(request: LinkRequest): void
  unlinkCard(request: LinkRequest): void
  /** Today's time only: past days are rebuilt from the records, never changed. */
  linkTime(request: LinkTimeRequest): void
  /** Takes a stretch of today's time off its card, for good: no rule or Claude puts it back. */
  unlinkTime(request: SpanRef): void
  /** A stretch of today's time was away from the Mac, though it saw me there. */
  markAway(request: SpanRef): void
  /** Rejects when the link is not open in a herdr pane now, or herdr can't be reached. */
  openInHerdr(request: OpenInHerdrRequest): Promise<void>
  /**
   * A new Claude session in herdr for the card, with its details in Claude's
   * input, not sent. It opens where the AI picked; the card links to it.
   */
  openNewClaude(request: OpenNewClaudeRequest): Promise<OpenNewClaudeResult>
  labelCard(request: LabelCardRequest): void
  markDone(cardId: string): void
  sendToBottom(cardId: string): void
  keepAsk(cardId: string): void
  dismissAsk(cardId: string): void
  /** `cardId` goes into `intoId`: its links, time and history move there, and it is gone. */
  mergeCard(request: MergeCardRequest): void
  addCard(request: AddCardRequest): Card
  /** Topics I make or change are mine too: Claude and the rules can't change them after. */
  createTopic(request: CreateTopicRequest): Topic
  renameTopic(request: RenameTopicRequest): void
  closeTopic(request: CloseTopicRequest): void
  /** The AI's plan for a change I asked for; nothing changes yet. */
  ask(request: AskRequest): Promise<AskProposal>
  /** All of the plan, or none of it. */
  applyAsk(request: ApplyAskRequest): AskResult
  /** Each card moved is a topic change of mine, so each one's topic is locked. */
  mergeTopic(request: MergeTopicRequest): void
  /** Locks the card's topic. */
  setCardTopic(request: SetCardTopicRequest): void
  setSettings(patch: BoardSettingsPatch): BoardSettings
  /**
   * Asks the polled inputs for fresh data: all of them with `force`, else
   * only those that last checked `REFRESH_MIN_AGE_MS` ago or more. Does
   * nothing while the Board is off or paused.
   */
  refresh(force: boolean): void
  /** For the Board events window: the latest `limit` events and trail entries, and what the engine thinks now. */
  inspect(limit: number): BoardInspect
  /** My time per card label over whole days; empty while the Board is not running. */
  labelTime(request: LabelTimeRequest): LabelTime[]
  /** What the Board's Claude runs used from day `from` to day `to`, and the runs of day `to`. */
  usage(request: UsageRequest): BoardUsage
  /** The Analytics tab's numbers for a range of whole days; empty days while the Board is not running. */
  analytics(request: AnalyticsRequest): BoardAnalytics
  /** Opens the Board events window; `opened: false` when the host has none (browser mode). */
  openInspector(): { opened: boolean }
}
