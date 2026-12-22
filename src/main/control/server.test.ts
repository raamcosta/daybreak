import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startControlServer, type ControlServer } from './server'

const log = { info: () => {}, error: () => {} }
let dir: string
let server: ControlServer | null = null

afterEach(() => {
  server?.close()
  server = null
  rmSync(dir, { recursive: true, force: true })
})

function start(): string {
  dir = mkdtempSync(join(tmpdir(), 'daybreak-control-'))
  const path = join(dir, 'control.sock')
  server = startControlServer(
    path,
    (args) => ({ stdout: `ran ${args.join(' ')}\n`, stderr: '', code: 0 }),
    log
  )
  return path
}

function send(path: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let answer = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(line))
    socket.on('data', (chunk: string) => (answer += chunk))
    socket.on('end', () => resolve(answer))
    socket.on('error', reject)
  })
}

async function listening(path: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      if (statSync(path).isSocket() && (statSync(path).mode & 0o777) === 0o600) return
    } catch {
      // not there yet
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('The socket never came up')
}

describe('control server', () => {
  it('runs one command line per connection and answers with its result', async () => {
    const path = start()
    await listening(path)
    const answer = await send(path, '{"args":["board","list"]}\n')
    expect(JSON.parse(answer)).toEqual({ stdout: 'ran board list\n', stderr: '', code: 0 })
  })

  it('opens the socket to my user only', async () => {
    const path = start()
    await listening(path)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('refuses a request that is not a list of strings', async () => {
    const path = start()
    await listening(path)
    const answer = JSON.parse(await send(path, '{"args":[1]}\n'))
    expect(answer).toMatchObject({ code: 1, stderr: expect.stringContaining('not {"args"') })
  })

  it('takes over the socket a crashed run left behind, but not another kind of file', async () => {
    dir = mkdtempSync(join(tmpdir(), 'daybreak-control-'))
    const path = join(dir, 'control.sock')
    const crash = `require('net').createServer().listen(${JSON.stringify(path)}, () => process.kill(process.pid, 'SIGKILL'))`
    expect(() => execFileSync(process.execPath, ['-e', crash])).toThrow()
    expect(statSync(path).isSocket()).toBe(true)

    server = startControlServer(path, () => ({ stdout: 'second\n', stderr: '', code: 0 }), log)
    await listening(path)
    expect(JSON.parse(await send(path, '{"args":[]}\n')).stdout).toBe('second\n')

    const file = join(dir, 'plain')
    writeFileSync(file, 'x')
    startControlServer(file, () => ({ stdout: '', stderr: '', code: 0 }), log).close()
    expect(statSync(file).isFile()).toBe(true)
  })
})
