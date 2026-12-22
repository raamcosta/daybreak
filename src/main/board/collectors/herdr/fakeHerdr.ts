import { rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import type { Subscription, WirePane, WireSnapshot } from './protocol'

interface Subscriber {
  socket: Socket
  subscriptions: Subscription[]
}

/**
 * A stand-in for herdr's socket server, with the shapes the real one sends
 * (protocol 22): it answers `session.snapshot` and `events.subscribe`, and
 * pushes the events a test asks for to the connections subscribed to them.
 * Like herdr, a second `events.subscribe` on one connection closes it.
 */
export class FakeHerdr {
  private server: Server | null = null
  private readonly sockets = new Set<Socket>()
  private readonly subscribers: Subscriber[] = []
  readonly methods: string[] = []

  constructor(
    readonly socketPath: string,
    public snapshot: WireSnapshot
  ) {}

  async start(): Promise<void> {
    await rm(this.socketPath, { force: true })
    const server = createServer((socket) => this.accept(socket))
    this.server = server
    await new Promise<void>((resolve) => server.listen(this.socketPath, resolve))
  }

  /** Stops listening and drops every connection, like herdr quitting. */
  async stop(): Promise<void> {
    this.dropConnections()
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(this.socketPath, { force: true })
  }

  dropConnections(): void {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    this.subscribers.splice(0)
  }

  /** The subscriptions of the newest open subscriber. */
  latestSubscriptions(): Subscription[] {
    return this.subscribers.at(-1)?.subscriptions ?? []
  }

  get subscriberCount(): number {
    return this.subscribers.length
  }

  /** A session event, e.g. `push('pane_focused', { pane_id, workspace_id })`. */
  push(type: string, data: Record<string, unknown>): void {
    for (const { socket, subscriptions } of this.subscribers) {
      const wanted = subscriptions.some((each) => each.type === type.replace('_', '.'))
      if (wanted) send(socket, { event: type, data: { type, ...data } })
    }
  }

  /** An agent status change, sent only to connections subscribed to that pane. */
  pushAgentStatus(pane: Pick<WirePane, 'pane_id' | 'workspace_id'>, status: string): void {
    for (const { socket, subscriptions } of this.subscribers) {
      const wanted = subscriptions.some(
        (each) => each.type === 'pane.agent_status_changed' && each.pane_id === pane.pane_id
      )
      if (!wanted) continue
      send(socket, {
        event: 'pane.agent_status_changed',
        data: {
          pane_id: pane.pane_id,
          workspace_id: pane.workspace_id,
          agent_status: status,
          agent: 'claude',
          display_agent: null,
          state_labels: {},
          title: null
        }
      })
    }
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket)
    socket.setEncoding('utf8')
    let buffer = ''
    let subscribed = false
    socket.on('close', () => {
      this.sockets.delete(socket)
      const at = this.subscribers.findIndex((each) => each.socket === socket)
      if (at >= 0) this.subscribers.splice(at, 1)
    })
    socket.on('error', () => {})
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const request = JSON.parse(buffer.slice(0, end)) as {
          id: string
          method: string
          params: { subscriptions?: Subscription[] }
        }
        buffer = buffer.slice(end + 1)
        this.methods.push(request.method)
        if (request.method === 'session.snapshot') {
          send(socket, {
            id: request.id,
            result: { type: 'session_snapshot', snapshot: this.snapshot }
          })
        } else if (request.method === 'events.subscribe') {
          if (subscribed) {
            socket.destroy()
            return
          }
          subscribed = true
          this.subscribers.push({ socket, subscriptions: request.params.subscriptions ?? [] })
          send(socket, { id: request.id, result: { type: 'subscription_started' } })
        } else {
          send(socket, {
            id: request.id,
            error: { code: 'unknown_method', message: request.method }
          })
        }
      }
    })
  }
}

function send(socket: Socket, message: unknown): void {
  socket.write(`${JSON.stringify(message)}\n`)
}
