import type { Engine, EngineFactory } from '../types'
import { BoardEngine, type EngineOptions } from './engine'

export { BoardEngine, ENGINE_SEEN_KEY, HEARTBEAT_MS, STALE_MS, type EngineOptions } from './engine'
export {
  CHROME_BUNDLE_IDS,
  HERDR_APP_BUNDLE_IDS,
  SYSTEM_BUNDLE_IDS,
  TERMINAL_BUNDLE_IDS,
  terminalBundleIds
} from './context'
export { JOURNAL_GOALS_KEY } from './goals'
export {
  REASONER_MAX_RUNS_PER_HOUR,
  REASONER_MODEL,
  REASONER_STATE_KEY,
  UNLINKED_SPAN_MS,
  type ReasonerOptions
} from './reasoner'
export { SLACK_REASON_DELAY_MS } from './rules'

/** Does nothing with events: the Board stores them and shows what the store has. */
export const noopEngine: EngineFactory = (): Engine => ({
  handle: () => {},
  focused: () => {},
  hurry: () => {},
  stop: () => {}
})

/** The timeline, the rules and, when `options.reasoner` is given, the reasoner. */
export function boardEngine(options: EngineOptions = {}): EngineFactory {
  return (ctx) => new BoardEngine(ctx, options)
}

/** The engine the Board runs unless told otherwise. The app passes its own, with the reasoner. */
export const defaultEngine: EngineFactory = boardEngine()
