import type {
  HerdrPaneInfo,
  AskProposal,
  AskResult,
  ActivityKind,
  BoardInspectUpdate,
  BoardThinking,
  ActivityReason,
  BoardEvent,
  BoardEventInput,
  BoardSettings,
  BoardSettingsPatch,
  CollectorMode,
  CollectorStatus,
  PowerMeeting
} from '@shared/board'
import type { HerdrPlace } from './engine/placer'
import type { BoardStore } from './store'

/** Time and timers, injected so tests can move time by hand. */
export interface Clock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout)
}

export interface Logger {
  info(message: string): void
  warn(message: string, error?: unknown): void
  error(message: string, error?: unknown): void
}

/** Writes to the console with a `[board]` or `[board:<name>]` prefix. */
export function consoleLogger(name?: string): Logger {
  const prefix = name ? `[board:${name}]` : '[board]'
  return {
    info: (message) => console.log(prefix, message),
    warn: (message, error) =>
      error === undefined ? console.warn(prefix, message) : console.warn(prefix, message, error),
    error: (message, error) =>
      error === undefined ? console.error(prefix, message) : console.error(prefix, message, error)
  }
}

export interface ActivityChange {
  state: ActivityKind
  /** When the new state really began: for idle, when the last input was. */
  since: number
  reason: ActivityReason
  /** The calendar meeting I'm in while giving no input. Only with `active`. */
  meeting?: PowerMeeting | null
}

/** Am I at the Mac? Collectors and pollers read it, and pollers only poll while `active`. */
export interface Activity {
  readonly state: ActivityKind
  readonly since: number
  /** The calendar meeting I'm in while giving no input, when the Mac can tell. */
  readonly meeting?: PowerMeeting | null
  /** Time since the last keyboard or mouse input, when the Mac can tell. */
  idleMs?(): number
  /** Called after each change. Returns a function that removes the listener. */
  onChange(listener: (change: ActivityChange) => void): () => void
  /** Called when input stops for `NO_INPUT_MS`, and when it comes again. */
  onInputChange?(listener: (change: InputChange) => void): () => void
}

export interface InputChange {
  idle: boolean
  /** The last input, or the first one after the break. */
  since: number
}

/** What the Board gives each collector when it starts. */
export interface CollectorContext {
  /** Stores an event (once per id) and hands it to the engine. Safe to call often. */
  emit(event: BoardEventInput): void
  activity: Activity
  /** The current settings; read them on each use, they can change. */
  settings(): BoardSettings
  /** Returns a function that removes the listener. */
  onSettingsChange(listener: (settings: BoardSettings) => void): () => void
  /**
   * Saves a change to the settings, e.g. a token the input made, as if I made
   * it on the page: settings listeners run and a new snapshot is pushed.
   */
  updateSettings(patch: BoardSettingsPatch): BoardSettings
  /** Call when `status()` would answer something new, so the sidebar updates. */
  statusChanged(): void
  /**
   * The link keys on the open cards. Inputs still only report; this lets one
   * look up what the board already links to (Jira asks about those tickets).
   */
  openCardLinks(): string[]
  log: Logger
  clock: Clock
}

/**
 * One input (app focus, herdr, GitHub…). It only reports what it sees as
 * events; it never reasons. Each lives in `collectors/<name>/` and is listed
 * in `collectors/index.ts`.
 */
export interface Collector {
  /** Short and stable, e.g. `herdr`. */
  readonly id: string
  /** For the sidebar, e.g. "herdr". */
  readonly label: string
  readonly mode: CollectorMode
  /** May throw or reject: the Board logs it and shows the collector as `error`. */
  start(ctx: CollectorContext): void | Promise<void>
  /** Stops every watcher, timer and child process. Must not throw. */
  stop(): void
  status(): CollectorStatus
  /**
   * Polled inputs only: check now, unless the last check started less than
   * `minAgeMs` ago or one is running. Returns whether a check started.
   */
  checkNow?(minAgeMs: number): boolean
}

/** What the Board gives the engine. */
export interface EngineContext {
  store: BoardStore
  activity: Activity
  settings(): BoardSettings
  /** Called after each settings change. Returns a function that removes the listener. */
  onSettingsChange(listener: (settings: BoardSettings) => void): () => void
  /** Call after changing spans or cards, so a new snapshot is pushed. */
  changed(): void
  log: Logger
  clock: Clock
}

/**
 * Turns events into spans and card moves: the timeline, the rules and the
 * reasoner. The Board calls `handle` with each new batch of stored events,
 * one batch at a time, in order.
 */
export interface Engine {
  handle(events: BoardEvent[]): void | Promise<void>
  /**
   * I just moved this card to Focused (or added it there). The engine makes
   * it the focused card and moves the one there before out, at once, so the
   * next snapshot never shows two. `who` says whose move it was (unset: mine).
   */
  focused(cardId: string, who?: 'you' | 'claude'): void
  /**
   * I asked for fresh data: until `untilMs`, the reasoner runs as soon as its
   * limits allow instead of waiting, so new asks show up quickly.
   */
  hurry(untilMs: number): void
  /** A change I ask for in my own words, as a plan; nothing changes until `applyAsk`. */
  ask?(request: { cardId: string | null; text: string }): Promise<AskProposal>
  /** Applies all of a plan from `ask`, or none of it. */
  applyAsk?(id: string): AskResult
  /** What it knows and thinks now, for the Board events window. Read only. */
  inspect?(): BoardThinking
  /** The herdr panes open now, as the inputs last said. */
  panes?(): HerdrPaneInfo[]
  /** Where a new Claude session for the card would open in herdr, if picked and still open. */
  placeOf?(cardId: string): HerdrPlace | null
  /** That spot, picked now by a quick run when there is none. */
  placeNow?(cardId: string): Promise<HerdrPlace>
  /** Stops its timers. Must not throw. */
  stop(): void
}

export type EngineFactory = (ctx: EngineContext) => Engine

/**
 * The Board events window, as the host has it. Electron opens a window;
 * browser mode has none, and the page opens a tab instead.
 */
export interface InspectorHost {
  /** Opens the window or brings it to the front. False when the host can't. */
  open(): boolean
  /** Updates are only made while this is true. */
  active(): boolean
  push(update: BoardInspectUpdate): void
}
