import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { ServerMessage } from '@shared/bridge'
import { ipcChannels } from '@shared/ipc'
import { startServer, type RunningServer } from './server'

const FAKE_CLAUDE = resolve('test/fake-claude/claude')

let base: string
let server: RunningServer
let origin: string
let wsUrl: string

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-server-')))
  const rendererDir = join(base, 'web')
  await mkdir(join(rendererDir, 'assets'), { recursive: true })
  await writeFile(
    join(rendererDir, 'index.html'),
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'" /></head><body></body></html>`
  )
  await writeFile(join(rendererDir, 'assets', 'app.js'), 'console.log(1)')
  await writeFile(join(base, 'secret.txt'), 'secret')
  server = await startServer({
    port: 0,
    rendererDir,
    paths: { isPackaged: false, resourcesPath: '', appPath: resolve('.') },
    routinesRoot: join(base, 'routines'),
    // Never the real CLI; no test here starts a run anyway.
    claude: async () => ({ binary: FAKE_CLAUDE, env: { FAKE_CLAUDE_FIXTURE: 'error-result' } }),
    skillsRoot: join(base, 'skills'),
    demo: false,
    run: async () => ({ exitCode: 0, stdout: '', stderr: '' })
  })
  await server.wired.ready
  origin = server.url.replace(/\/$/, '')
  wsUrl = `${origin.replace('http', 'ws')}/ws?token=${server.token}`
})

afterAll(async () => {
  await server.close()
  await rm(base, { recursive: true, force: true })
})

interface Client {
  socket: WebSocket
  invoke(channel: string, ...args: unknown[]): Promise<ServerMessage>
  nextEvent(): Promise<ServerMessage>
  close(): void
}

function connect(url = wsUrl, from = origin): Promise<Client> {
  return new Promise((resolvePromise, reject) => {
    const socket = new WebSocket(url, { origin: from })
    const events: ServerMessage[] = []
    const eventWaiters: ((m: ServerMessage) => void)[] = []
    const results = new Map<number, (m: ServerMessage) => void>()
    let nextId = 1
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as ServerMessage
      if (message.type === 'result') {
        results.get(message.id)?.(message)
        return
      }
      const waiter = eventWaiters.shift()
      if (waiter) waiter(message)
      else events.push(message)
    })
    socket.on('open', () =>
      resolvePromise({
        socket,
        invoke(channel, ...args) {
          const id = nextId++
          socket.send(JSON.stringify({ type: 'invoke', id, channel, args }))
          return new Promise((r) => results.set(id, r))
        },
        nextEvent: () =>
          new Promise((r) => {
            const queued = events.shift()
            if (queued) r(queued)
            else eventWaiters.push(r)
          }),
        close: () => socket.close()
      })
    )
    socket.on('unexpected-response', (_request, response) =>
      reject(new Error(`HTTP ${response.statusCode}`))
    )
    socket.on('error', reject)
  })
}

describe('WebSocket bridge', () => {
  it('answers invoke requests through the registered handlers', async () => {
    const client = await connect()
    expect(await client.invoke('app:getVersion')).toEqual({
      type: 'result',
      id: 1,
      ok: true,
      value: expect.stringMatching(/^\d+\.\d+\.\d+/)
    })
    const settings = await client.invoke('settings:get')
    expect(settings).toMatchObject({ ok: true, value: { maxConcurrentRuns: 2 } })
    client.close()
  })

  it('registers a handler for every channel in the shared list', () => {
    expect(server.registry.channels().sort()).toEqual(Object.keys(ipcChannels).sort())
  })

  it('sends handler errors back as serialized errors', async () => {
    const client = await connect()
    const answer = await client.invoke('shell:openExternal', 'file:///etc/passwd')
    expect(answer).toEqual({
      type: 'result',
      id: 1,
      ok: false,
      error: { name: 'Error', message: 'Only http and https links can be opened, not file:' }
    })
    client.close()
  })

  it('rejects channels that are not in the shared list', async () => {
    const client = await connect()
    const answer = await client.invoke('fs:readFile', '/etc/passwd')
    expect(answer).toMatchObject({
      ok: false,
      error: { message: 'Unknown IPC channel: fs:readFile' }
    })
    const proto = await client.invoke('__proto__')
    expect(proto).toMatchObject({ ok: false })
    client.close()
  })

  it('pushes events to every connected page', async () => {
    await mkdir(join(server.wired.routinesRoot, 'routines', 'peek'), { recursive: true })
    await writeFile(
      join(server.wired.routinesRoot, 'routines', 'peek', 'routine.md'),
      '---\ntitle: Peek\ndescription: x\nschedule: { days: [mon], time: "08:00" }\nsteps:\n  - { id: report, type: report }\n---\n'
    )
    const first = await connect()
    const second = await connect()

    const reply = await first.invoke('pipeline:start', { routineId: 'peek' })
    expect(reply).toMatchObject({ type: 'result', ok: true, value: { routineId: 'peek' } })
    // Writing the routine also pushes a definitions change, which may come first.
    let event = (await second.nextEvent()) as { event: string; payload: unknown }
    while (event.event !== 'pipeline:changed') {
      event = (await second.nextEvent()) as { event: string; payload: unknown }
    }
    expect(event).toMatchObject({
      event: 'pipeline:changed',
      payload: { refs: [reply.type === 'result' && reply.ok ? reply.value : null] }
    })
    first.close()
    second.close()
  })

  it('closes the socket on a message that is not an invoke', async () => {
    const client = await connect()
    const closed = new Promise<number>((r) => client.socket.on('close', (code) => r(code)))
    client.socket.send('not json')
    expect(await closed).toBe(1008)
  })
})

describe('WebSocket auth', () => {
  it('refuses a wrong or missing token', async () => {
    await expect(connect(wsUrl.replace(server.token, 'wrong'))).rejects.toThrow('HTTP 401')
    await expect(connect(wsUrl.replace(`?token=${server.token}`, ''))).rejects.toThrow('HTTP 401')
  })

  it('refuses other origins', async () => {
    await expect(connect(wsUrl, 'https://evil.example')).rejects.toThrow('HTTP 403')
  })

  it('accepts localhost as well as 127.0.0.1', async () => {
    const port = new URL(server.url).port
    const client = await connect(
      wsUrl.replace('127.0.0.1', 'localhost'),
      `http://localhost:${port}`
    )
    client.close()
  })
})

describe('page server', () => {
  it('serves index.html with the browser CSP and config', async () => {
    const response = await fetch(server.url)
    const html = await response.text()
    expect(response.headers.get('Content-Security-Policy')).toContain("frame-src 'none'")
    expect(html).toContain("frame-src 'none'")
    expect(html).toContain('name="daybreak-browser"')
    expect(html).not.toContain(server.token)
  })

  it('serves assets and nothing outside the renderer folder', async () => {
    expect((await fetch(`${origin}/assets/app.js`)).status).toBe(200)
    expect((await fetch(`${origin}/..%2Fsecret.txt`)).status).toBe(404)
    expect((await fetch(`${origin}/assets/..%2F..%2Fsecret.txt`)).status).toBe(404)
    expect((await fetch(`${origin}/missing.js`)).status).toBe(404)
  })

  it('refuses requests for another host name', async () => {
    const port = new URL(server.url).port
    const response = await rawGet(Number(port), '/', 'evil.example')
    expect(response).toContain('403')
  })
})

/** A GET with an exact path and Host header; fetch would clean up both. */
async function rawGet(port: number, path: string, host: string): Promise<string> {
  const { connect: tcp } = await import('node:net')
  return new Promise((resolvePromise, reject) => {
    const socket = tcp(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    })
    let text = ''
    socket.on('data', (chunk) => (text += chunk.toString()))
    socket.on('end', () => resolvePromise(text))
    socket.on('error', reject)
  })
}
