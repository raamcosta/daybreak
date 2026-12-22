import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { ChromeTab, type CollectorStatus } from '@shared/board'
import { isIgnored } from '../../ignore'
import type { Collector, CollectorContext } from '../../types'
import type { CollectorFactory } from '../index'
import { tabKeys } from './keys'

/** The extension sends the token in this header with every request. */
export const TOKEN_HEADER = 'x-daybreak-token'
/** Without a request for this long, Chrome counts as closed or its extension as off. */
export const LIVE_MS = 12 * 60 * 1000
/**
 * The extension checks in on a timer, but nothing tells it that Daybreak
 * started again. Until it has had time to, silence says nothing.
 */
export const FIRST_CHECK_IN_MS = 6 * 60 * 1000
/** How long to wait before trying a taken port again. */
export const RETRY_MS = 60 * 1000
/** A tab change is a few hundred bytes; anything much bigger is not from the extension. */
const MAX_BODY_BYTES = 16 * 1024
const HOST = '127.0.0.1'

/** A long random token, safe to paste and to send in a header. */
export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

/** Compares in constant time, whatever the lengths, so the token can't be guessed byte by byte. */
function sameToken(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b) && expected.length > 0
}

/** The site only, e.g. `https://bank.example`, for a tab whose title is ignored. */
function siteOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const tooBig = new HttpError(413, 'The body is too big')
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) return reject(tooBig)
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) reject(tooBig)
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function reply(res: ServerResponse, status: number, message?: string): void {
  if (res.headersSent) return
  if (message === undefined) {
    res.writeHead(status).end()
    return
  }
  // An error may come before the body is read, so close the connection rather than read the rest.
  const headers = { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }
  res.writeHead(status, headers).end(message)
}

/**
 * Chrome tab changes, sent by the Daybreak Board extension to a small HTTP
 * server on 127.0.0.1. Every request must carry the token from Board
 * settings, which this input makes on its first start.
 *
 * - `POST /tab` with a `ChromeTab` body emits `chrome/tab`.
 * - `POST /check` only checks the token (the extension's options page uses it).
 */
export class ChromeCollector implements Collector {
  readonly id = 'chrome'
  readonly label = 'Chrome'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private server: Server | null = null
  /** The port asked for in settings; the real one is `port`. */
  private wantedPort: number | null = null
  private error: string | null = null
  private lastRequestAt: number | null = null
  private startedAt = 0
  private firstCheckInTimer: unknown
  private lastEventAt: number | null = null
  /** The extension sends the same tab again when it checks in; only a new one is an event. */
  private lastTab: string | null = null
  private staleTimer: unknown
  private retryTimer: unknown
  private unsubscribe: (() => void) | null = null

  /** The port the server listens on, or null when it doesn't. */
  get port(): number | null {
    const address = this.server?.address()
    return address && typeof address === 'object' ? address.port : null
  }

  async start(ctx: CollectorContext): Promise<void> {
    this.ctx = ctx
    this.startedAt = ctx.clock.now()
    this.firstCheckInTimer = ctx.clock.setTimeout(() => {
      this.firstCheckInTimer = undefined
      ctx.statusChanged()
    }, FIRST_CHECK_IN_MS)
    if (!ctx.settings().chromeToken) {
      ctx.updateSettings({ chromeToken: newToken() })
      ctx.log.info('Made a token for the Chrome extension')
    }
    this.unsubscribe = ctx.onSettingsChange((settings) => {
      if (settings.chromePort !== this.wantedPort) void this.listen()
    })
    await this.listen()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.close()
    const clock = this.ctx?.clock
    if (clock && this.staleTimer !== undefined) clock.clearTimeout(this.staleTimer)
    if (clock && this.firstCheckInTimer !== undefined) clock.clearTimeout(this.firstCheckInTimer)
    this.staleTimer = undefined
    this.firstCheckInTimer = undefined
    this.ctx = null
  }

  status(): CollectorStatus {
    const base = {
      id: this.id,
      label: this.label,
      mode: this.mode,
      lastEventAt: this.lastEventAt,
      lastPollAt: null
    }
    if (this.error) return { ...base, state: 'error', message: this.error }
    const now = this.ctx?.clock.now() ?? Date.now()
    if (this.lastRequestAt !== null && now - this.lastRequestAt < LIVE_MS) {
      return { ...base, state: 'live', message: null }
    }
    if (this.lastRequestAt !== null) {
      return {
        ...base,
        state: 'off',
        message: 'No word from Chrome for 12 minutes: it is closed, or the extension is off'
      }
    }
    if (now - this.startedAt < FIRST_CHECK_IN_MS) {
      return { ...base, state: 'polling', message: 'Waiting for Chrome to check in' }
    }
    return { ...base, state: 'needs-setup', message: 'Load the Daybreak Board extension in Chrome' }
  }

  /** (Re)starts the server on the port in settings. Never rejects: a failure shows in `status()`. */
  private listen(): Promise<void> {
    const ctx = this.ctx
    if (!ctx) return Promise.resolve()
    this.close()
    const port = ctx.settings().chromePort
    this.wantedPort = port
    const server = createServer((req, res) => void this.handle(req, res))
    this.server = server
    let listening = false
    return new Promise((resolve) => {
      server.on('error', (cause: NodeJS.ErrnoException) => {
        if (listening) return ctx.log.error('The Chrome server failed', cause)
        if (this.server !== server) return resolve()
        this.server = null
        this.error =
          cause.code === 'EADDRINUSE'
            ? `Port ${port} is taken by another program. Quit it, or change the Chrome port in Board settings`
            : `Could not listen on port ${port}: ${cause.message}`
        ctx.log.warn(this.error)
        this.retryTimer = ctx.clock.setTimeout(() => {
          this.retryTimer = undefined
          void this.listen()
        }, RETRY_MS)
        ctx.statusChanged()
        resolve()
      })
      server.listen(port, HOST, () => {
        listening = true
        if (this.server === server && this.error) {
          this.error = null
          ctx.statusChanged()
        }
        resolve()
      })
    })
  }

  private close(): void {
    const clock = this.ctx?.clock
    if (clock && this.retryTimer !== undefined) clock.clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const server = this.server
    this.server = null
    if (server) {
      server.close()
      server.closeAllConnections()
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const path = (req.url ?? '').split('?')[0]
      if (path !== '/tab' && path !== '/check') throw new HttpError(404, 'Not found')
      if (req.method !== 'POST') throw new HttpError(405, 'Use POST')
      // A web page could reach 127.0.0.1 too; only the extension may.
      const origin = req.headers.origin
      if (origin !== undefined && !origin.startsWith('chrome-extension://')) {
        throw new HttpError(403, 'Only the Daybreak Board extension may call this')
      }
      const ctx = this.ctx
      if (!ctx) throw new HttpError(503, 'The Board is stopping')
      const given = req.headers[TOKEN_HEADER]
      if (typeof given !== 'string' || !sameToken(given, ctx.settings().chromeToken)) {
        throw new HttpError(401, 'Wrong token. Copy it again from Board settings')
      }
      const body = await readBody(req)
      this.seen(ctx)
      if (path === '/check') return reply(res, 204)
      let json: unknown
      try {
        json = JSON.parse(body)
      } catch {
        throw new HttpError(400, 'The body is not JSON')
      }
      const tab = ChromeTab.safeParse(json)
      if (!tab.success) throw new HttpError(400, `Not a tab: ${tab.error.message}`)
      this.emitTab(ctx, tab.data)
      reply(res, 204)
    } catch (error) {
      if (error instanceof HttpError) return reply(res, error.status, error.message)
      this.ctx?.log.error('A Chrome request failed', error)
      reply(res, 500, 'Something went wrong in Daybreak')
    }
  }

  private emitTab(ctx: CollectorContext, tab: ChromeTab): void {
    const ignored = isIgnored(tab.title, ctx.settings().ignoreTitlePatterns)
    const payload = ignored ? { ...tab, url: siteOf(tab.url), title: '' } : tab
    const sig = JSON.stringify(payload)
    if (sig === this.lastTab) return
    this.lastTab = sig
    ctx.emit({
      source: 'chrome',
      kind: 'tab',
      payload,
      keys: ignored ? [] : tabKeys(tab.url, tab.title)
    })
    this.lastEventAt = ctx.clock.now()
    ctx.statusChanged()
  }

  /** Any request with the right token means the extension is set up. */
  private seen(ctx: CollectorContext): void {
    const wasLive = this.status().state === 'live'
    this.lastRequestAt = ctx.clock.now()
    if (this.staleTimer !== undefined) ctx.clock.clearTimeout(this.staleTimer)
    this.staleTimer = ctx.clock.setTimeout(() => {
      this.staleTimer = undefined
      ctx.statusChanged()
    }, LIVE_MS)
    if (!wasLive) ctx.statusChanged()
  }
}

export const chromeCollector: CollectorFactory = () => new ChromeCollector()
