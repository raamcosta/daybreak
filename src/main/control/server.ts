import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import type { CommandResult } from './commands'

/** A request bigger than this is not a command line. */
const MAX_REQUEST_BYTES = 64 * 1024

export interface ControlServer {
  close(): void
}

export interface ControlLog {
  info(message: string): void
  error(message: string, error?: unknown): void
}

/**
 * Listens on a Unix socket that only my user can open. Each connection sends
 * one line of JSON, `{"args": [...]}`, and gets one line back: the command's
 * output and exit code.
 */
export function startControlServer(
  path: string,
  run: (args: string[]) => CommandResult,
  log: ControlLog
): ControlServer {
  removeStale(path)
  const server: Server = createServer((socket) => serve(socket, run, log))
  server.on('error', (error) => log.error(`The control socket stopped (${path})`, error))
  // Its folder is already mine only; this keeps it so if the folder ever opens up.
  server.listen(path, () => {
    try {
      chmodSync(path, 0o600)
      log.info(`Listening on ${path}`)
    } catch (error) {
      log.error('Could not make the control socket private; closing it', error)
      server.close()
    }
  })
  return {
    close() {
      server.close()
    }
  }
}

function serve(socket: Socket, run: (args: string[]) => CommandResult, log: ControlLog): void {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  socket.on('data', (chunk: string) => {
    buffer += chunk
    if (buffer.length > MAX_REQUEST_BYTES) {
      socket.end(reply({ stdout: '', stderr: 'The request is too big\n', code: 1 }))
      return
    }
    const end = buffer.indexOf('\n')
    if (end === -1) return
    socket.removeAllListeners('data')
    socket.end(reply(answer(buffer.slice(0, end), run, log)))
  })
}

function answer(
  line: string,
  run: (args: string[]) => CommandResult,
  log: ControlLog
): CommandResult {
  let args: unknown
  try {
    args = (JSON.parse(line) as { args?: unknown }).args
  } catch {
    args = null
  }
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
    return { stdout: '', stderr: 'The request is not {"args": [...]}\n', code: 1 }
  }
  try {
    return run(args)
  } catch (error) {
    log.error('A control command failed', error)
    return {
      stdout: '',
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
      code: 1
    }
  }
}

function reply(result: CommandResult): string {
  return `${JSON.stringify(result)}\n`
}

/** A run that crashed leaves its socket, and listen fails on it. Only a socket is removed. */
function removeStale(path: string): void {
  try {
    if (existsSync(path) && lstatSync(path).isSocket()) unlinkSync(path)
  } catch {
    // listen reports it if the path is still taken.
  }
}
