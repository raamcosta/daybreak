import {
  BRIDGE_PATH,
  TOKEN_PARAM,
  type BrowserConfig,
  type InvokeMessage,
  type ServerMessage
} from '@shared/bridge'
import { isIpcChannel, isIpcEvent, type DaybreakApi, type IpcEvent } from '@shared/ipc'
import { browserConfig } from './browserMode'

const TOKEN_KEY = 'daybreak.token'

/** Takes the token from `?token=` once and keeps it for the tab, so a reload still works. */
export function takeToken(location: Location, storage: Storage, history: History): string | null {
  const url = new URL(location.href)
  const fromUrl = url.searchParams.get(TOKEN_PARAM)
  if (fromUrl) {
    storage.setItem(TOKEN_KEY, fromUrl)
    url.searchParams.delete(TOKEN_PARAM)
    history.replaceState(null, '', url.toString())
    return fromUrl
  }
  return storage.getItem(TOKEN_KEY)
}

export interface BridgeOptions {
  /** `ws://host/ws?token=…` */
  url: string
  createSocket?: (url: string) => WebSocket
  reconnectMs?: number
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/**
 * The same `DaybreakApi` the preload gives the Electron window, over a
 * WebSocket. Calls made while connecting wait; calls in flight when the
 * socket drops are rejected, and it reconnects.
 */
export function createBrowserBridge(options: BridgeOptions): DaybreakApi {
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url))
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const pending = new Map<number, Pending>()
  let queue: string[] = []
  let nextId = 1
  let socket: WebSocket

  const dispatch = (event: string, payload: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }

  const connect = (): void => {
    socket = createSocket(options.url)
    socket.addEventListener('open', () => {
      for (const message of queue) socket.send(message)
      queue = []
    })
    socket.addEventListener('message', (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as ServerMessage
      if (message.type === 'event') {
        dispatch(message.event, message.payload)
        return
      }
      const call = pending.get(message.id)
      if (!call) return
      pending.delete(message.id)
      if (message.ok) call.resolve(message.value)
      else
        call.reject(Object.assign(new Error(message.error.message), { name: message.error.name }))
    })
    socket.addEventListener('close', () => {
      for (const call of pending.values()) call.reject(new Error('Lost the connection to Daybreak'))
      pending.clear()
      setTimeout(connect, options.reconnectMs ?? 1000)
    })
  }
  connect()

  return {
    invoke(channel, ...args) {
      if (!isIpcChannel(channel)) {
        return Promise.reject(new Error(`Unknown IPC channel: ${channel}`))
      }
      const id = nextId++
      const message = JSON.stringify({ type: 'invoke', id, channel, args } satisfies InvokeMessage)
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
        if (socket.readyState === WebSocket.OPEN) socket.send(message)
        else queue.push(message)
      })
    },
    on(event, listener) {
      if (!isIpcEvent(event)) throw new Error(`Unknown IPC event: ${event}`)
      const set = listeners.get(event) ?? new Set()
      const wrapped = listener as (payload: unknown) => void
      set.add(wrapped)
      listeners.set(event, set)
      return () => {
        set.delete(wrapped)
      }
    }
  }
}

export interface BrowserMode extends BrowserConfig {
  hasToken: boolean
}

/**
 * Installs the WebSocket bridge as `window.daybreak` when there is no preload,
 * i.e. when the page runs in a normal browser. Returns null in Electron.
 */
export function installBrowserBridge(): BrowserMode | null {
  if (window.daybreak) return null
  const config = browserConfig()
  if (!config) throw new Error('No window.daybreak and no browser-mode config')
  const token = takeToken(window.location, window.sessionStorage, window.history) ?? ''
  if (token === '') {
    window.daybreak = withLocalFocus(disconnected())
    return { ...config, hasToken: false }
  }
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${scheme}://${window.location.host}${BRIDGE_PATH}?${TOKEN_PARAM}=${encodeURIComponent(token)}`
  const api = createBrowserBridge({ url })
  window.daybreak = withLocalFocus(api)
  return { ...config, hasToken: true }
}

/** Without a token the server would refuse every connection, so don't try. */
function disconnected(): DaybreakApi {
  return {
    invoke: () => Promise.reject(new Error('No token: open the link the server printed')),
    on: () => () => {}
  }
}

/** Electron tells the page about window focus from main; here the page can see it itself. */
function withLocalFocus(api: DaybreakApi): DaybreakApi {
  const focusEvent: IpcEvent = 'app:focusChanged'
  return {
    invoke: api.invoke,
    on(event, listener) {
      if (event !== focusEvent) return api.on(event, listener)
      const onFocus = (): void => listener({ focused: true } as Parameters<typeof listener>[0])
      const onBlur = (): void => listener({ focused: false } as Parameters<typeof listener>[0])
      window.addEventListener('focus', onFocus)
      window.addEventListener('blur', onBlur)
      return () => {
        window.removeEventListener('focus', onFocus)
        window.removeEventListener('blur', onBlur)
      }
    }
  }
}
