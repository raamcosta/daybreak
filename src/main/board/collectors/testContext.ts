import { DEFAULT_BOARD_SETTINGS, type BoardEventInput, type BoardSettings } from '@shared/board'
import { systemClock, type Clock, type CollectorContext } from '../types'

/** A collector context for tests: it keeps what is emitted and lets the test change settings. */
export interface TestContext extends CollectorContext {
  events: BoardEventInput[]
  /** The events of one kind, e.g. `focus`. */
  kinds(kind: string): BoardEventInput[]
  setSettings(patch: Partial<BoardSettings>): void
  statusChanges: number
  /** What `openCardLinks` answers. */
  links: string[]
}

export function testContext(
  options: { clock?: Clock; settings?: Partial<BoardSettings> } = {}
): TestContext {
  let settings: BoardSettings = { ...DEFAULT_BOARD_SETTINGS, ...options.settings }
  const listeners = new Set<(settings: BoardSettings) => void>()
  const events: BoardEventInput[] = []
  const ctx: TestContext = {
    events,
    kinds: (kind) => events.filter((event) => event.kind === kind),
    setSettings: (patch) => {
      settings = { ...settings, ...patch }
      for (const listener of [...listeners]) listener(settings)
    },
    statusChanges: 0,
    links: [],
    openCardLinks: () => ctx.links,
    emit: (event) => {
      events.push(event)
    },
    activity: { state: 'active', since: 0, onChange: () => () => {} },
    settings: () => settings,
    updateSettings: (patch) => {
      ctx.setSettings(patch)
      return settings
    },
    onSettingsChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    statusChanged: () => {
      ctx.statusChanges++
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
    clock: options.clock ?? systemClock
  }
  return ctx
}
