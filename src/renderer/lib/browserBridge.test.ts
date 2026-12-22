import { describe, expect, it } from 'vitest'
import { BROWSER_META_NAME } from '@shared/bridge'
import { createBrowserBridge, takeToken } from './browserBridge'
import { browserConfig } from './browserMode'

class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING
  sent: unknown[] = []

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  open(): void {
    this.readyState = WebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }

  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
  }

  drop(): void {
    this.readyState = WebSocket.CLOSED
    this.dispatchEvent(new Event('close'))
  }
}

function setup(): { api: ReturnType<typeof createBrowserBridge>; sockets: FakeSocket[] } {
  const sockets: FakeSocket[] = []
  const api = createBrowserBridge({
    url: 'ws://127.0.0.1:5199/ws?token=t',
    reconnectMs: 0,
    createSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    }
  })
  return { api, sockets }
}

describe('browser bridge', () => {
  it('sends calls made before the socket opens, then answers them', async () => {
    const { api, sockets } = setup()
    const socket = sockets[0] as FakeSocket
    const version = api.invoke('app:getVersion')
    expect(socket.sent).toEqual([])

    socket.open()
    expect(socket.sent).toEqual([{ type: 'invoke', id: 1, channel: 'app:getVersion', args: [] }])
    socket.receive({ type: 'result', id: 1, ok: true, value: '1.2.3' })
    expect(await version).toBe('1.2.3')
  })

  it('rejects with the error main sent', async () => {
    const { api, sockets } = setup()
    const socket = sockets[0] as FakeSocket
    socket.open()
    const call = api.invoke('shell:openExternal', 'file:///x')
    socket.receive({
      type: 'result',
      id: 1,
      ok: false,
      error: { name: 'Error', message: 'Only http and https links can be opened, not file:' }
    })
    await expect(call).rejects.toThrow('Only http and https links can be opened, not file:')
  })

  it('passes events to listeners until they unsubscribe', () => {
    const { api, sockets } = setup()
    const socket = sockets[0] as FakeSocket
    socket.open()
    const seen: unknown[] = []
    const off = api.on('pipeline:changed', (payload) => seen.push(payload))
    socket.receive({ type: 'event', event: 'pipeline:changed', payload: { refs: [] } })
    off()
    socket.receive({ type: 'event', event: 'pipeline:changed', payload: { refs: [] } })
    expect(seen).toEqual([{ refs: [] }])
  })

  it('refuses names that are not in the shared lists', async () => {
    const { api } = setup()
    const invoke = api.invoke as (channel: string) => Promise<unknown>
    await expect(invoke('fs:readFile')).rejects.toThrow('Unknown IPC channel: fs:readFile')
    const on = api.on as (event: string, listener: () => void) => void
    expect(() => on('secret:event', () => {})).toThrow('Unknown IPC event')
  })

  it('rejects calls in flight when the connection drops, and reconnects', async () => {
    const { api, sockets } = setup()
    const socket = sockets[0] as FakeSocket
    socket.open()
    const call = api.invoke('settings:get')
    socket.drop()
    await expect(call).rejects.toThrow('Lost the connection')
    await new Promise((r) => setTimeout(r, 5))
    expect(sockets).toHaveLength(2)
  })
})

describe('token', () => {
  it('takes the token from the URL once and keeps it for the tab', () => {
    window.history.replaceState(null, '', '/?token=abc&x=1')
    expect(takeToken(window.location, window.sessionStorage, window.history)).toBe('abc')
    expect(window.location.search).toBe('?x=1')
    expect(takeToken(window.location, window.sessionStorage, window.history)).toBe('abc')
    window.sessionStorage.clear()
  })
})

describe('browser config', () => {
  it('reads the config the server put in index.html, and is null in Electron', () => {
    expect(browserConfig()).toBeNull()
    const meta = document.createElement('meta')
    meta.name = BROWSER_META_NAME
    meta.content = JSON.stringify({ demo: true })
    document.head.append(meta)
    expect(browserConfig()).toEqual({ demo: true })
    meta.remove()
  })
})
