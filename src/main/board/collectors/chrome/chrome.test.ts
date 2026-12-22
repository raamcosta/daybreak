import { createServer, type Server } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardEventInput,
  type BoardSettings,
  type BoardSettingsPatch
} from '@shared/board'
import { FakeClock } from '../../testSupport'
import type { Activity, CollectorContext } from '../../types'
import { ChromeCollector, FIRST_CHECK_IN_MS, LIVE_MS, RETRY_MS, TOKEN_HEADER } from '.'
import { pullRequestUrl, tabKeys } from './keys'

const NOON = new Date(2026, 10, 26, 12, 0).getTime()
const TOKEN = 'a-long-test-token'
const quiet = { info: () => {}, warn: () => {}, error: () => {} }

const activity: Activity = { state: 'active', since: NOON, onChange: () => () => {} }

interface FakeContext {
  ctx: CollectorContext
  emitted: BoardEventInput[]
  statusChanges(): number
}

/** A Board around one collector: settings in memory, emitted events in a list. */
function fakeContext(clock: FakeClock, initial: Partial<BoardSettings>): FakeContext {
  let settings: BoardSettings = { ...DEFAULT_BOARD_SETTINGS, chromePort: 0, ...initial }
  const listeners = new Set<(settings: BoardSettings) => void>()
  const emitted: BoardEventInput[] = []
  let statusChanges = 0
  const ctx: CollectorContext = {
    emit: (event) => emitted.push(event),
    activity,
    settings: () => settings,
    onSettingsChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    updateSettings: (patch: BoardSettingsPatch) => {
      settings = { ...settings, ...patch }
      for (const listener of listeners) listener(settings)
      return settings
    },
    statusChanged: () => statusChanges++,
    openCardLinks: () => [],
    log: quiet,
    clock
  }
  return { ctx, emitted, statusChanges: () => statusChanges }
}

const tab = {
  tabId: 7,
  windowId: 1,
  url: 'https://github.com/acme/app/pull/253/files#diff-1',
  title: '[ABC-321] Fix crash by someone · Pull Request #253'
}

let clock: FakeClock
let collector: ChromeCollector
let fake: FakeContext

async function startWith(initial: Partial<BoardSettings>): Promise<void> {
  clock = new FakeClock(NOON)
  fake = fakeContext(clock, initial)
  collector = new ChromeCollector()
  await collector.start(fake.ctx)
}

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = { [TOKEN_HEADER]: TOKEN }
): Promise<Response> {
  return fetch(`http://127.0.0.1:${collector.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

describe('the Chrome input', () => {
  beforeEach(async () => {
    await startWith({ chromeToken: TOKEN })
  })

  afterEach(() => {
    collector.stop()
  })

  it('emits a chrome/tab event with url, pr and ticket keys', async () => {
    const response = await post('/tab', tab)

    expect(response.status).toBe(204)
    expect(fake.emitted).toEqual([
      {
        source: 'chrome',
        kind: 'tab',
        payload: tab,
        keys: [
          'url:https://github.com/acme/app/pull/253/files',
          'pr:https://github.com/acme/app/pull/253',
          'ticket:ABC-321'
        ]
      }
    ])
  })

  it('sends the same tab once, so the extension checking in adds nothing', async () => {
    await post('/tab', tab)
    await post('/tab', tab)
    await post('/tab', { ...tab, tabId: 9, title: 'Another' })
    await post('/tab', tab)

    expect(fake.emitted.map((event) => (event.payload as { title: string }).title)).toEqual([
      tab.title,
      'Another',
      tab.title
    ])
  })

  it('rejects a missing or wrong token, and a request from a web page', async () => {
    expect((await post('/tab', tab, {})).status).toBe(401)
    expect((await post('/tab', tab, { [TOKEN_HEADER]: 'nope' })).status).toBe(401)
    expect((await post('/tab', tab, { [TOKEN_HEADER]: `${TOKEN}x` })).status).toBe(401)
    expect(
      (await post('/tab', tab, { [TOKEN_HEADER]: TOKEN, origin: 'https://evil.example' })).status
    ).toBe(403)
    expect(
      (await post('/tab', tab, { [TOKEN_HEADER]: TOKEN, origin: 'chrome-extension://abc' })).status
    ).toBe(204)
    expect(fake.emitted).toHaveLength(1)
  })

  it('rejects other paths, other methods and bodies that are not tabs', async () => {
    expect((await post('/other', tab)).status).toBe(404)
    const get = await fetch(`http://127.0.0.1:${collector.port}/tab`, {
      headers: { [TOKEN_HEADER]: TOKEN }
    })
    expect(get.status).toBe(405)
    expect((await post('/tab', '{not json')).status).toBe(400)
    expect((await post('/tab', { ...tab, tabId: 'seven' })).status).toBe(400)
    expect((await post('/tab', { url: tab.url })).status).toBe(400)
    expect((await post('/tab', { ...tab, title: 'x'.repeat(20_000) })).status).toBe(413)
    expect(fake.emitted).toEqual([])
  })

  it('cuts a tab whose title is ignored down to its site, with no keys, whatever the case', async () => {
    collector.stop()
    await startWith({ chromeToken: TOKEN, ignoreTitlePatterns: ['bank', '(bad'] })

    await post('/tab', { ...tab, url: 'https://bank.example/account/ABC-1', title: 'My Bank' })

    expect(fake.emitted[0]).toMatchObject({
      payload: { url: 'https://bank.example', title: '' },
      keys: []
    })
  })

  it('waits for the first check-in, is live for 12 minutes after a call, then says Chrome is quiet', async () => {
    expect(collector.status()).toMatchObject({
      state: 'polling',
      message: 'Waiting for Chrome to check in'
    })

    expect((await post('/check', '')).status).toBe(204)
    expect(collector.status()).toMatchObject({ state: 'live', lastEventAt: null })
    expect(fake.emitted).toEqual([])

    await post('/tab', tab)
    expect(collector.status()).toMatchObject({ state: 'live', lastEventAt: NOON })

    const changes = fake.statusChanges()
    clock.advance(LIVE_MS)
    expect(fake.statusChanges()).toBeGreaterThan(changes)
    expect(collector.status()).toMatchObject({ state: 'off' })
    expect(collector.status().message).toContain('12 minutes')
  })

  it('needs setup when the extension has not called in its first minutes, wrong tokens aside', async () => {
    await post('/check', '', { [TOKEN_HEADER]: 'nope' })
    const changes = fake.statusChanges()
    clock.advance(FIRST_CHECK_IN_MS)
    expect(fake.statusChanges()).toBe(changes + 1)
    expect(collector.status()).toMatchObject({
      state: 'needs-setup',
      message: 'Load the Daybreak Board extension in Chrome'
    })
  })
})

describe('starting the Chrome input', () => {
  let blocker: Server | undefined

  afterEach(() => {
    collector.stop()
    blocker?.close()
    blocker = undefined
  })

  it('makes and saves a token when there is none', async () => {
    await startWith({ chromeToken: '' })

    const token = fake.ctx.settings().chromeToken
    expect(token.length).toBeGreaterThanOrEqual(40)
    expect((await post('/check', '', { [TOKEN_HEADER]: token })).status).toBe(204)
  })

  it('keeps a token it already has', async () => {
    await startWith({ chromeToken: TOKEN })
    expect(fake.ctx.settings().chromeToken).toBe(TOKEN)
  })

  it('shows an error when the port is taken, and tries again later', async () => {
    const server = createServer()
    blocker = server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0

    await startWith({ chromeToken: TOKEN, chromePort: port })

    expect(collector.port).toBeNull()
    expect(collector.status()).toMatchObject({ state: 'error' })
    expect(collector.status().message).toContain(`Port ${port} is taken`)

    await new Promise<void>((resolve) => server.close(() => resolve()))
    blocker = undefined
    clock.advance(RETRY_MS)
    await waitFor(() => collector.port === port)
    expect(collector.status().state).toBe('polling')
  })

  it('moves to a new port when the setting changes', async () => {
    await startWith({ chromeToken: TOKEN })
    const before = collector.port
    const next = await freePort()

    fake.ctx.updateSettings({ chromePort: next })
    await waitFor(() => collector.port === next)

    expect(next).not.toBe(before)
    expect((await post('/check', '')).status).toBe(204)
    await expect(
      fetch(`http://127.0.0.1:${before}/check`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: TOKEN }
      })
    ).rejects.toThrow()
  })

  it('stops listening when stopped', async () => {
    await startWith({ chromeToken: TOKEN })
    const port = collector.port
    collector.stop()

    await expect(
      fetch(`http://127.0.0.1:${port}/check`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: TOKEN }
      })
    ).rejects.toThrow()
  })
})

/** A port nothing listens on, found by asking the system for one and letting it go. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address && typeof address === 'object' ? address.port : 0
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(condition()).toBe(true)
}

describe('tab keys', () => {
  it('normalises any GitHub pull request page to the pull request URL', () => {
    expect(pullRequestUrl('https://github.com/org/repo/pull/12')).toBe(
      'https://github.com/org/repo/pull/12'
    )
    expect(pullRequestUrl('https://github.com/org/repo/pull/12/files?w=1#diff')).toBe(
      'https://github.com/org/repo/pull/12'
    )
    expect(pullRequestUrl('https://www.github.com/org/repo/pull/12/commits/abc')).toBe(
      'https://github.com/org/repo/pull/12'
    )
    expect(pullRequestUrl('https://github.com/org/repo/pulls')).toBeNull()
    expect(pullRequestUrl('https://github.com/org/repo/pull/12abc')).toBeNull()
    expect(pullRequestUrl('https://github.com/org/repo/issues/12')).toBeNull()
    expect(pullRequestUrl('https://gitlab.com/org/repo/pull/12')).toBeNull()
    expect(pullRequestUrl('not a url')).toBeNull()
  })

  it('finds ticket keys in the URL and the title, once each', () => {
    expect(
      tabKeys('https://acme.atlassian.net/browse/ABC-101?q=XYZ-1%20x', 'ABC-101 Fix it')
    ).toEqual([
      'url:https://acme.atlassian.net/browse/ABC-101?q=XYZ-1%20x',
      'ticket:ABC-101',
      'ticket:XYZ-1'
    ])
  })

  it('gives no url key for an empty URL', () => {
    expect(tabKeys('', 'New Tab')).toEqual([])
  })
})
