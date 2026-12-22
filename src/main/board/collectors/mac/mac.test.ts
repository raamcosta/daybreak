import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardEventInput,
  type BoardSettings,
  type CollectorStatus
} from '@shared/board'
import { FakeClock } from '../../testSupport'
import type { Activity, Collector, CollectorContext } from '../../types'
import {
  FrontmostApp,
  NEEDS_ACCESSIBILITY,
  RESTART_BACKOFF_MS,
  STABLE_RUN_MS,
  createMacCollector,
  helperPath,
  parseHelperLine,
  spawnHelper,
  type HelperProcess
} from '.'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()

/** A helper the test drives by hand. */
class FakeHelper implements HelperProcess {
  stopped = false
  private lines: ((line: string) => void)[] = []
  private exits: ((reason: string) => void)[] = []

  constructor(readonly args: string[]) {}

  onLine(listener: (line: string) => void): void {
    this.lines.push(listener)
  }

  onErrorLine(): void {
    // The collector only logs stderr.
  }

  onExit(listener: (reason: string) => void): void {
    this.exits.push(listener)
  }

  stop(): void {
    this.stopped = true
  }

  print(line: object | string): void {
    const text = typeof line === 'string' ? line : JSON.stringify(line)
    for (const listener of this.lines) listener(text)
  }

  crash(reason = 'exited with code 1'): void {
    for (const listener of this.exits) listener(reason)
  }
}

const idle: Activity = { state: 'active', since: NOON, onChange: () => () => {} }

/** The collector with a fake helper, fake settings and a fake clock. */
class Harness {
  readonly clock = new FakeClock(NOON)
  readonly helpers: FakeHelper[] = []
  readonly events: BoardEventInput[] = []
  readonly warnings: string[] = []
  readonly collector: Collector
  readonly ctx: CollectorContext
  readonly frontmost = new FrontmostApp()
  private settings: BoardSettings
  private listeners = new Set<(settings: BoardSettings) => void>()

  constructor(overrides: Partial<BoardSettings>, prepare: (() => Promise<void>) | null) {
    this.settings = { ...DEFAULT_BOARD_SETTINGS, ...overrides }
    this.ctx = {
      emit: (event) => this.events.push(event),
      activity: idle,
      settings: () => this.settings,
      onSettingsChange: (listener) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
      updateSettings: (patch) => {
        this.changeSettings(patch)
        return this.settings
      },
      statusChanged: () => {},
      openCardLinks: () => [],
      log: { info: () => {}, warn: (message) => this.warnings.push(message), error: () => {} },
      clock: this.clock
    }
    this.collector = createMacCollector({
      path: '/helper',
      spawn: (path, args) => {
        expect(path).toBe('/helper')
        const helper = new FakeHelper(args)
        this.helpers.push(helper)
        return helper
      },
      prepare,
      frontmost: this.frontmost
    })
  }

  latest(): FakeHelper {
    const helper = this.helpers.at(-1)
    if (!helper) throw new Error('no helper started')
    return helper
  }

  changeSettings(patch: Partial<BoardSettings>): void {
    this.settings = { ...this.settings, ...patch }
    for (const listener of this.listeners) listener(this.settings)
  }

  status(): Pick<CollectorStatus, 'state' | 'message'> {
    const { state, message } = this.collector.status()
    return { state, message }
  }
}

function setup(
  overrides: Partial<BoardSettings> = {},
  prepare: (() => Promise<void>) | null = null
): Harness {
  return new Harness(overrides, prepare)
}

const app = { type: 'app', bundleId: 'com.mitchellh.ghostty', name: 'Ghostty', pid: 42 }
const window = (
  title: string | null,
  bundleId = 'com.mitchellh.ghostty',
  name = 'Ghostty'
): Record<string, unknown> => ({
  type: 'window',
  bundleId,
  name,
  pid: 42,
  title
})

describe('parseHelperLine', () => {
  it('reads the three kinds of line', () => {
    expect(parseHelperLine('{"type":"status","accessibility":false}')).toEqual({
      type: 'status',
      accessibility: false
    })
    expect(parseHelperLine(JSON.stringify(app))).toEqual(app)
    expect(parseHelperLine(JSON.stringify(window(null)))).toEqual(window(null))
  })

  it('rejects lines that are not JSON or not a known shape', () => {
    expect(parseHelperLine('')).toBeNull()
    expect(parseHelperLine('hello')).toBeNull()
    expect(parseHelperLine('{"type":"app","bundleId":"x"}')).toBeNull()
    expect(parseHelperLine('{"type":"mystery"}')).toBeNull()
  })
})

describe('the mac collector', () => {
  it('tells other inputs which app is in front, and forgets it when the helper stops', async () => {
    const t = setup()
    await t.collector.start(t.ctx)
    expect(t.frontmost.current()).toBeNull()
    t.latest().print(app)
    expect(t.frontmost.current()).toBe('com.mitchellh.ghostty')
    t.latest().crash()
    expect(t.frontmost.current()).toBeNull()
  })

  it('emits app focus, window and status events from the helper', async () => {
    const t = setup({ windowTitles: true })
    await t.collector.start(t.ctx)
    t.latest().print({ type: 'status', accessibility: true })
    t.latest().print(app)
    t.latest().print(window('ABC-101 fix the popup — daybreak'))

    expect(t.events).toEqual([
      { source: 'mac', kind: 'helper-status', payload: { accessibility: true }, keys: [] },
      {
        source: 'mac',
        kind: 'app-focus',
        payload: { bundleId: 'com.mitchellh.ghostty', name: 'Ghostty', pid: 42 },
        keys: []
      },
      {
        source: 'mac',
        kind: 'window',
        payload: {
          bundleId: 'com.mitchellh.ghostty',
          name: 'Ghostty',
          title: 'ABC-101 fix the popup — daybreak',
          private: false
        },
        keys: ['ticket:ABC-101']
      }
    ])
    expect(t.status()).toEqual({ state: 'live', message: null })
    expect(t.collector.status().lastEventAt).toBe(NOON)
  })

  it('skips bad lines with a warning and repeats of the same window', async () => {
    const t = setup({ windowTitles: true })
    await t.collector.start(t.ctx)
    t.latest().print('not json')
    t.latest().print(window('a'))
    t.latest().print(window('a'))
    t.latest().print(window('b'))
    expect(t.events.map((event) => (event.payload as { title: string }).title)).toEqual(['a', 'b'])
    expect(t.warnings).toHaveLength(1)
  })

  it('drops titles when window titles are off, and does not ask the helper for them', async () => {
    const t = setup({ windowTitles: false })
    await t.collector.start(t.ctx)
    expect(t.latest().args).toEqual([])
    t.latest().print(window('secret plans'))
    expect(t.events[0]).toMatchObject({ payload: { title: null, private: false }, keys: [] })
  })

  it('makes ignored apps private, with no title', async () => {
    const t = setup({ windowTitles: true })
    await t.collector.start(t.ctx)
    t.latest().print(window('Chat with Alice', 'com.apple.MobileSMS', 'Messages'))
    expect(t.events[0]).toMatchObject({
      payload: { bundleId: 'com.apple.MobileSMS', title: null, private: true },
      keys: []
    })
  })

  it('makes titles that match an ignore pattern private, and skips broken patterns', async () => {
    const t = setup({ windowTitles: true, ignoreTitlePatterns: ['[broken', 'bank'] })
    await t.collector.start(t.ctx)
    t.latest().print(window('My Bank — statements ABC-1'))
    t.latest().print(window('ABC-2 notes'))
    expect(t.events.map((event) => [event.payload, event.keys])).toEqual([
      [{ bundleId: 'com.mitchellh.ghostty', name: 'Ghostty', title: null, private: true }, []],
      [
        {
          bundleId: 'com.mitchellh.ghostty',
          name: 'Ghostty',
          title: 'ABC-2 notes',
          private: false
        },
        ['ticket:ABC-2']
      ]
    ])
    expect(t.warnings).toEqual([
      'Skipped an ignore pattern that is not a valid regular expression: [broken'
    ])
  })

  it('needs setup while window titles are on and Accessibility is not allowed', async () => {
    const t = setup({ windowTitles: true })
    await t.collector.start(t.ctx)
    expect(t.latest().args).toEqual(['--titles'])
    t.latest().print({ type: 'status', accessibility: false })
    expect(t.status()).toEqual({ state: 'needs-setup', message: NEEDS_ACCESSIBILITY })
    t.latest().print({ type: 'status', accessibility: true })
    expect(t.status()).toEqual({ state: 'live', message: null })
  })

  it('is live without Accessibility while window titles are off', async () => {
    const t = setup({ windowTitles: false })
    await t.collector.start(t.ctx)
    t.latest().print({ type: 'status', accessibility: false })
    expect(t.status()).toEqual({ state: 'live', message: null })
  })

  it('restarts the helper with the prompt when window titles are turned on', async () => {
    const t = setup({ windowTitles: false })
    await t.collector.start(t.ctx)
    const first = t.latest()
    t.changeSettings({ windowTitles: true })
    expect(first.stopped).toBe(true)
    expect(t.latest().args).toEqual(['--titles', '--prompt-accessibility'])

    // Lines from the old helper no longer count.
    first.print(app)
    expect(t.events).toEqual([])

    t.changeSettings({ windowTitles: false })
    expect(t.helpers).toHaveLength(3)
    expect(t.latest().args).toEqual([])

    // Other settings leave the helper alone.
    t.changeSettings({ ignoreApps: [] })
    expect(t.helpers).toHaveLength(3)
  })

  it('restarts a crashed helper with a growing wait, and shows the error meanwhile', async () => {
    const t = setup()
    await t.collector.start(t.ctx)
    t.latest().crash('stopped by SIGSEGV')
    expect(t.status()).toEqual({
      state: 'error',
      message: 'The activity helper stopped (stopped by SIGSEGV). Restarting in 1 s.'
    })

    t.clock.advance(RESTART_BACKOFF_MS[0] - 1)
    expect(t.helpers).toHaveLength(1)
    t.clock.advance(1)
    expect(t.helpers).toHaveLength(2)
    expect(t.latest().args).toEqual([])

    t.latest().crash()
    expect(t.status().message).toContain('Restarting in 2 s')
    t.clock.advance(RESTART_BACKOFF_MS[1])
    expect(t.helpers).toHaveLength(3)

    // A helper that printed something is healthy again.
    t.latest().print({ type: 'status', accessibility: true })
    expect(t.status()).toEqual({ state: 'live', message: null })

    // After a long, healthy run, the wait starts small again.
    t.clock.advance(STABLE_RUN_MS)
    t.latest().crash()
    expect(t.status().message).toContain('Restarting in 1 s')
  })

  it('retries when the dev helper cannot be built', async () => {
    let builds = 0
    const t = setup({}, async () => {
      builds++
      if (builds === 1) throw new Error('Could not build the activity helper: swiftc not found')
    })
    await t.collector.start(t.ctx)
    await flush()
    expect(t.helpers).toHaveLength(0)
    expect(t.status()).toEqual({
      state: 'error',
      message: 'Could not build the activity helper: swiftc not found. Restarting in 1 s.'
    })
    t.clock.advance(RESTART_BACKOFF_MS[0])
    await flush()
    expect(builds).toBe(2)
    expect(t.helpers).toHaveLength(1)
    expect(t.status()).toEqual({ state: 'live', message: null })
  })

  it('stops the helper and every timer on stop', async () => {
    const t = setup()
    await t.collector.start(t.ctx)
    const helper = t.latest()
    helper.crash()
    t.collector.stop()
    expect(t.clock.pending).toBe(0)
    expect(t.status()).toEqual({ state: 'off', message: null })

    await t.collector.start(t.ctx)
    t.collector.stop()
    expect(t.latest().stopped).toBe(true)
    t.changeSettings({ windowTitles: true })
    expect(t.helpers).toHaveLength(2)
  })
})

describe('helperPath', () => {
  it('uses Resources when packaged and the dev build folder otherwise', () => {
    expect(helperPath({ isPackaged: true, resourcesPath: '/App/Resources', appPath: '/x' })).toBe(
      '/App/Resources/daybreak-activity-helper'
    )
    expect(helperPath({ isPackaged: false, resourcesPath: '', appPath: '/repo' })).toBe(
      '/repo/native/activity-helper/build/daybreak-activity-helper'
    )
  })
})

describe('spawnHelper', () => {
  it('reads lines from a real process, which exits when its stdin closes', async () => {
    process.env.FAKE_HELPER_LINES = JSON.stringify([JSON.stringify(app)])
    try {
      const helper = spawnHelper(resolve('test/fake-activity-helper'), ['--titles'])
      const lines: string[] = []
      const exited = new Promise<string>((done) => helper.onExit(done))
      const gotTwo = new Promise<void>((done) =>
        helper.onLine((line) => {
          lines.push(line)
          if (lines.length === 2) done()
        })
      )
      await gotTwo
      expect(JSON.parse(lines[0])).toEqual({ type: 'args', args: ['--titles'] })
      expect(parseHelperLine(lines[1])).toEqual(app)
      helper.stop()
      expect(await exited).toMatch(/exited with code 0|stopped by SIGTERM/)
    } finally {
      delete process.env.FAKE_HELPER_LINES
    }
  })

  it('reports a program that is missing as an exit', async () => {
    const helper = spawnHelper('/nowhere/daybreak-activity-helper', [])
    expect(await new Promise<string>((done) => helper.onExit(done))).toContain('ENOENT')
  })
})

/** Lets pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}
