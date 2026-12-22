import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { z } from 'zod'
import {
  BRIDGE_PATH,
  TOKEN_PARAM,
  serializeError,
  type BrowserConfig,
  type ServerMessage
} from '@shared/bridge'
import type { ShellLike } from '../main/app/ipc'
import type { BoardHost } from '../main/board'
import { execFileRunner, type CommandRunner, type TerminalDeps } from '../main/terminal'
import type { ClaudeEnvironment } from '../main/pipeline'
import type { AppPaths } from '../main/appFiles'
import { wireApp, type WiredApp } from '../main/wiring'
import {
  appVersion,
  demoCommandRunner,
  demoShell,
  noPresence,
  systemShell,
  toastNotifier,
  type Emit
} from './host'
import { allowedOrigins, hostAllowed, servePage } from './http'
import { HandlerRegistry } from './registry'
import { clockJumpWake } from './wake'

const HOST = '127.0.0.1'
const WAKE_CHECK_MS = 30_000
const WAKE_JUMP_MS = 2 * 60_000

export interface ServerOptions {
  /** 0 picks a free port. */
  port: number
  /** The built renderer (index.html and assets). */
  rendererDir: string
  paths: AppPaths
  /** Unset: `~/routines` if it exists, else in Daybreak's app data folder. */
  routinesRoot?: string
  /** Unset: the real `claude`. */
  claude?: () => Promise<ClaudeEnvironment>
  skillsRoot?: string
  demo: boolean
  /** Unset: a random one. */
  token?: string
  /** For `open`; unset: the system's. */
  run?: CommandRunner
  /** Unset: an empty Board in a temp folder, with no inputs. Never the app's real Board folder. */
  board?: BoardHost
}

export interface RunningServer {
  url: string
  /** The URL to open once; the page keeps the token for the tab. */
  urlWithToken: string
  token: string
  wired: WiredApp
  registry: HandlerRegistry
  close(): Promise<void>
}

const Invoke = z.object({
  type: z.literal('invoke'),
  id: z.number().int(),
  channel: z.string(),
  args: z.array(z.unknown())
})

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const token = options.token ?? randomBytes(24).toString('base64url')
  const registry = new HandlerRegistry()
  const sockets = new WebSocketServer({ noServer: true })
  const clients = new Set<WebSocket>()

  const emit: Emit = (event, payload) => {
    const message = JSON.stringify({ type: 'event', event, payload } satisfies ServerMessage)
    for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(message)
  }

  const page = createServer()
  // The page server listens last, once every handler is in place.
  const config: BrowserConfig = { demo: options.demo }

  const run = options.run ?? execFileRunner
  const shell: ShellLike = options.demo ? demoShell(emit) : systemShell(run)
  const terminal = options.demo
    ? (deps: TerminalDeps): TerminalDeps => ({ ...deps, run: demoCommandRunner(emit) })
    : undefined
  const wake = clockJumpWake({
    intervalMs: WAKE_CHECK_MS,
    thresholdMs: WAKE_JUMP_MS,
    now: () => Date.now(),
    timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) }
  })

  const boardTemp = options.board
    ? undefined
    : await realpath(await mkdtemp(join(tmpdir(), 'daybreak-board-')))
  const board: BoardHost = options.board ?? {
    dataDir: join(boardTemp ?? '', 'board'),
    power: null,
    collectors: []
  }
  const removeBoardTemp = async (): Promise<void> => {
    // The Board may still be writing its day file after dispose.
    if (boardTemp) await rm(boardTemp, { recursive: true, force: true, maxRetries: 5 })
  }

  const wired = wireApp({
    ipc: registry,
    emit,
    app: { getVersion: () => appVersion(options.paths.appPath) },
    shell,
    notifier: toastNotifier(emit),
    ...noPresence,
    power: wake,
    paths: options.paths,
    nodePath: process.execPath,
    routinesRoot: options.routinesRoot,
    claude: options.claude,
    terminal,
    skillsRoot: options.skillsRoot,
    board
  })

  page.on('request', (request, response) => {
    if (!hostAllowed(request, port)) {
      response.writeHead(403).end()
      return
    }
    servePage({ rendererDir: options.rendererDir, port, config }, request, response).catch(
      (error: unknown) => {
        console.error('Could not serve', request.url, error)
        if (!response.headersSent) response.writeHead(500)
        response.end()
      }
    )
  })

  page.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refusal = refuseUpgrade(request, port, token)
    if (refusal) {
      socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
      clients.add(client)
      client.on('close', () => clients.delete(client))
      client.on('message', (data) => void answer(client, data))
    })
  })

  const answer = async (client: WebSocket, data: RawData): Promise<void> => {
    let parsed: z.infer<typeof Invoke>
    try {
      parsed = Invoke.parse(JSON.parse(data.toString()))
    } catch {
      client.close(1008, 'Bad message')
      return
    }
    let reply: ServerMessage
    try {
      const value = await registry.invoke(parsed.channel, parsed.args)
      reply = { type: 'result', id: parsed.id, ok: true, value }
    } catch (error) {
      reply = { type: 'result', id: parsed.id, ok: false, error: serializeError(error) }
    }
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(reply))
  }

  let port: number
  try {
    port = await listen(page, options.port)
  } catch (error) {
    wake.stop()
    wired.dispose()
    await removeBoardTemp()
    throw error
  }
  const url = `http://${HOST}:${port}/`
  return {
    url,
    urlWithToken: `${url}?${TOKEN_PARAM}=${encodeURIComponent(token)}`,
    token,
    wired,
    registry,
    async close() {
      wake.stop()
      wired.dispose()
      for (const client of clients) client.terminate()
      sockets.close()
      await close(page)
      await removeBoardTemp()
    }
  }
}

/** The HTTP status line to refuse with, or null to accept. */
function refuseUpgrade(request: IncomingMessage, port: number, token: string): string | null {
  if (!hostAllowed(request, port)) return '403 Forbidden'
  if (!allowedOrigins(port).includes(request.headers.origin ?? '')) return '403 Forbidden'
  const url = new URL(request.url ?? '/', 'http://page')
  if (url.pathname !== BRIDGE_PATH) return '404 Not Found'
  if (!sameSecret(url.searchParams.get(TOKEN_PARAM) ?? '', token)) return '401 Unauthorized'
  return null
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, HOST, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}

function close(server: Server): Promise<void> {
  server.closeAllConnections()
  return new Promise((resolve) => server.close(() => resolve()))
}
