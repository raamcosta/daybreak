import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { programPath } from '../../../../terminal/programPath'

/** The Herdr app's window isn't open, so it can't answer. */
export class HerdrAppNotRunning extends Error {
  constructor(message = "The Herdr app isn't running") {
    super(message)
    this.name = 'HerdrAppNotRunning'
  }
}

/** A running `hc events`. */
export interface EventStream {
  /** Called once, when it exits or could not start. */
  onExit(listener: (reason: string) => void): void
  stop(): void
}

/** How the input reaches the Herdr app. Tests pass a fake; nothing here writes to herdr. */
export interface HerdrAppCli {
  /** Starts `hc events`; `onLine` gets each line it prints. */
  events(onLine: (line: string) => void): EventStream
  /** Runs `herdr-app ls` or `herdr-app status` and gives what it printed. Rejects with `HerdrAppNotRunning` when the window isn't open. */
  read(command: 'ls' | 'status'): Promise<string>
}

/** A short command that hangs must not hold up the input. */
const READ_TIMEOUT_MS = 10_000

/**
 * The CLIs by full path: an app opened from the Dock has no login PATH.
 * `herdr-app` says "no Herdr window" when the app isn't running.
 */
export function systemHerdrAppCli(
  paths: { hc: string; herdrApp: string } = {
    hc: programPath('hc'),
    herdrApp: programPath('herdr-app')
  }
): HerdrAppCli {
  return {
    events(onLine) {
      const child = spawn(paths.hc, ['events'], { stdio: ['ignore', 'pipe', 'pipe'] })
      const listeners: ((reason: string) => void)[] = []
      let stderr = ''
      let exited = false
      const exit = (reason: string): void => {
        if (exited) return
        exited = true
        for (const listener of listeners) listener(reason)
      }
      child.on('error', (error) => exit(error.message))
      child.on('exit', (code, signal) => {
        const why = signal ? `stopped by ${signal}` : `exited with code ${code}`
        exit(stderr.trim() ? `${why}: ${stderr.trim().slice(0, 300)}` : why)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000)
      })
      createInterface({ input: child.stdout }).on('line', onLine)
      return {
        onExit: (listener) => listeners.push(listener),
        stop: () => {
          if (!exited) child.kill('SIGTERM')
        }
      }
    },
    read(command) {
      return new Promise((resolve, reject) => {
        execFile(
          paths.herdrApp,
          [command],
          { timeout: READ_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
          (error, stdout, stderr) => {
            if (!error) return resolve(stdout)
            const said = stderr.trim() || error.message
            if (said.includes('no Herdr window')) reject(new HerdrAppNotRunning())
            else reject(new Error(`herdr-app ${command}: ${said.slice(0, 300)}`))
          }
        )
      })
    }
  }
}
