import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  DEFAULT_BOARD_SETTINGS,
  type ActivityKind,
  type BoardEventInput,
  type BoardSettings,
  type BoardSettingsPatch
} from '@shared/board'
import { FakeClock } from '../../testSupport'
import type { Activity, ActivityChange, CollectorContext } from '../../types'
import { createPollHost, type PollHostLink } from './host'

export const FAKE_CLAUDE = resolve('test/fake-claude/claude')

/** Activity that a test changes by hand. */
export class FakeActivity implements Activity {
  state: ActivityKind = 'active'
  since = 0
  private readonly listeners = new Set<(change: ActivityChange) => void>()

  onChange(listener: (change: ActivityChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  set(state: ActivityKind, since: number): void {
    this.state = state
    this.since = since
    const reason = state === 'active' ? 'input' : state === 'away' ? 'idle' : 'pause'
    for (const listener of [...this.listeners]) listener({ state, since, reason })
  }
}

export interface PollWorld {
  clock: FakeClock
  activity: FakeActivity
  ctx: CollectorContext
  emitted: BoardEventInput[]
  dataDir: string
  host: PollHostLink
  /** The fake claude replays this fixture on the next run. */
  fixture: string
  /** The app's usage-limit pause, as the routine queue would report it. */
  appLimitUntil: number | null
  /** How many times claude was started. */
  claudeRuns: number
  /** What `openCardLinks` answers: the link keys on the open cards. */
  links: string[]
}

/** A Board around one polled input, a temp data folder, and a poll host that runs the fake claude. */
export function pollWorld(start: number, settings: Partial<BoardSettings> = {}): PollWorld {
  const clock = new FakeClock(start)
  const activity = new FakeActivity()
  activity.since = start
  let current: BoardSettings = { ...DEFAULT_BOARD_SETTINGS, ...settings }
  const listeners = new Set<(settings: BoardSettings) => void>()
  const emitted: BoardEventInput[] = []
  const quiet = { info: () => {}, warn: () => {}, error: () => {} }
  const host = createPollHost(clock)
  const world: PollWorld = {
    clock,
    activity,
    emitted,
    dataDir: realpathSync(mkdtempSync(join(tmpdir(), 'daybreak-pollers-'))),
    host,
    fixture: 'board-slack-poll',
    appLimitUntil: null,
    claudeRuns: 0,
    links: [],
    ctx: {
      emit: (event) => emitted.push(event),
      activity,
      settings: () => current,
      onSettingsChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      updateSettings: (patch: BoardSettingsPatch) => {
        current = { ...current, ...patch }
        for (const listener of listeners) listener(current)
        return current
      },
      statusChanged: () => {},
      openCardLinks: () => world.links,
      log: quiet,
      clock
    }
  }
  host.connect({
    environment: async () => {
      world.claudeRuns++
      return { binary: FAKE_CLAUDE, env: { ...process.env, FAKE_CLAUDE_FIXTURE: world.fixture } }
    },
    guard: { nodePath: process.execPath, scriptPath: '/nowhere/claude-guard.mjs' },
    usageLimitUntil: () => world.appLimitUntil
  })
  return world
}
