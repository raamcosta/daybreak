import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appFile, devFile, type AppPaths } from '../../../appFiles'

/** A running helper, as the collector sees it. Tests pass a fake. */
export interface HelperProcess {
  /** Each line it prints on stdout. */
  onLine(listener: (line: string) => void): void
  /** Each line it prints on stderr. */
  onErrorLine(listener: (line: string) => void): void
  /** Called once, when it exits or could not start. */
  onExit(listener: (reason: string) => void): void
  /** Closes its stdin, so it exits on its own, and kills it to be sure. */
  stop(): void
}

export type SpawnHelper = (path: string, args: string[]) => HelperProcess

export function helperPath(app: AppPaths): string {
  return appFile(app, 'activityHelper')
}

let building: Promise<void> | null = null

/**
 * Builds the dev helper when it is missing or older than its source. Rejects
 * with the build output. The Mac and calendar inputs both run the helper, so
 * a build already running is shared.
 */
export function buildDevHelper(app: AppPaths): Promise<void> {
  building ??= runBuild(app).finally(() => {
    building = null
  })
  return building
}

function runBuild(app: AppPaths): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      devFile(app, 'scripts/build-activity-helper.sh'),
      [],
      { timeout: 120_000 },
      (error, _stdout, stderr) => {
        if (error)
          reject(
            new Error(`Could not build the activity helper: ${stderr.trim() || error.message}`)
          )
        else resolve()
      }
    )
  })
}

/** Starts the real helper program. */
export const spawnHelper: SpawnHelper = (path, args) => {
  const child = spawn(path, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const exitListeners: ((reason: string) => void)[] = []
  let exited = false
  const exit = (reason: string): void => {
    if (exited) return
    exited = true
    for (const listener of exitListeners) listener(reason)
  }
  child.on('error', (error) => exit(error.message))
  child.on('exit', (code, signal) =>
    exit(signal ? `stopped by ${signal}` : `exited with code ${code}`)
  )
  // Writing to a helper that just died must not throw in the app.
  child.stdin.on('error', () => {})
  const stdout = createInterface({ input: child.stdout })
  const stderr = createInterface({ input: child.stderr })
  return {
    onLine: (listener) => stdout.on('line', listener),
    onErrorLine: (listener) => stderr.on('line', listener),
    onExit: (listener) => exitListeners.push(listener),
    stop: () => {
      child.stdin.end()
      if (!exited) child.kill('SIGTERM')
    }
  }
}
