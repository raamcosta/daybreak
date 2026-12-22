import { createConnection, type Socket } from 'node:net'
import type { Subscription } from './protocol'

/** herdr's socket is missing or refuses: the server isn't running. */
export class HerdrNotRunning extends Error {
  constructor() {
    super("herdr isn't running")
  }
}

/** A JSON line socket: calls `onMessage` with each parsed line. */
function openLines(
  socketPath: string,
  onMessage: (message: unknown) => void,
  onClose: (error: Error | null) => void
): Socket {
  const socket = createConnection(socketPath)
  socket.setEncoding('utf8')
  let buffer = ''
  let failure: Error | null = null
  socket.on('data', (chunk: string) => {
    buffer += chunk
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (!line) continue
      try {
        onMessage(JSON.parse(line))
      } catch {
        // Not JSON: skip the line, keep the connection.
      }
    }
  })
  socket.on('error', (error: NodeJS.ErrnoException) => {
    failure =
      error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? new HerdrNotRunning() : error
  })
  socket.on('close', () => onClose(failure))
  return socket
}

interface Answer {
  id?: unknown
  result?: unknown
  error?: { message?: unknown }
}

/** One request on its own connection, closed after the answer. Rejects on an error answer. */
export function herdrRequest(
  socketPath: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 5000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = `daybreak:${method}`
    let done = false
    const finish = (error: Error | null, result?: unknown): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    const socket = openLines(
      socketPath,
      (message) => {
        const answer = message as Answer
        if (answer?.id !== id) return
        if (answer.error) finish(new Error(`herdr: ${String(answer.error.message ?? 'error')}`))
        else finish(null, answer.result)
      },
      (error) => finish(error ?? new Error('herdr closed the connection'))
    )
    const timer = setTimeout(() => finish(new Error(`herdr did not answer ${method}`)), timeoutMs)
    socket.write(`${JSON.stringify({ id, method, params })}\n`)
  })
}

export interface SubscriptionHandlers {
  /** herdr accepted the subscription. */
  started(): void
  /** Each pushed line after that. */
  message(message: unknown): void
  /** The connection ended: `error` is null when closed on purpose or by herdr without one. */
  closed(error: Error | null): void
}

export interface HerdrSubscription {
  /** Closes it; `closed` is not called. */
  close(): void
}

/** Opens a connection that takes one `events.subscribe` and then streams events. */
export function herdrSubscribe(
  socketPath: string,
  subscriptions: Subscription[],
  handlers: SubscriptionHandlers
): HerdrSubscription {
  const id = 'daybreak:subscribe'
  let open = true
  let started = false
  const socket = openLines(
    socketPath,
    (message) => {
      if (!open) return
      const answer = message as Answer
      if (!started && answer?.id === id) {
        if (answer.error) {
          handlers.closed(new Error(`herdr: ${String(answer.error.message ?? 'error')}`))
          open = false
          socket.destroy()
          return
        }
        started = true
        handlers.started()
        return
      }
      handlers.message(message)
    },
    (error) => {
      if (!open) return
      open = false
      handlers.closed(error)
    }
  )
  socket.write(`${JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions } })}\n`)
  return {
    close: () => {
      open = false
      socket.destroy()
    }
  }
}
