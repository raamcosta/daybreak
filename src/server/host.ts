import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IpcEvent, IpcEventPayload } from '@shared/ipc'
import type { ShellLike } from '../main/app/ipc'
import { Notifier } from '../main/notifications/notifier'
import type { CommandRunner } from '../main/terminal'
import type { HostDeps } from '../main/wiring'

export type Emit = <E extends IpcEvent>(event: E, payload: IpcEventPayload<E>) => void

/** Opens things with the system `open` (macOS) or `xdg-open`. */
export function systemShell(run: CommandRunner, platform = process.platform): ShellLike {
  const opener = platform === 'darwin' ? 'open' : 'xdg-open'
  return {
    async openExternal(url) {
      const protocol = new URL(url).protocol
      if (protocol !== 'http:' && protocol !== 'https:') {
        throw new Error(`Only http and https links can be opened, not ${protocol}`)
      }
      const result = await run(opener, [url])
      if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `${opener} failed`)
    },
    async openPath(path) {
      // `--` so a path that starts with a dash is not read as a flag.
      const result = await run(opener, ['--', path])
      return result.exitCode === 0 ? '' : result.stderr.trim() || `${opener} failed`
    }
  }
}

/** Demo mode opens nothing on the Mac; it says what it would have done. */
export function demoShell(emit: Emit): ShellLike {
  const tell = (body: string): void => emit('notifications:toast', { title: 'Demo', body })
  return {
    async openExternal(url) {
      tell(`Would open ${url}`)
    },
    async openPath(path) {
      tell(`Would open ${path}`)
      return ''
    }
  }
}

/** Demo "Open in terminal": records the commands instead of starting herdr, Ghostty or claude. */
export function demoCommandRunner(emit: Emit): CommandRunner {
  return async (command, args) => {
    if (command === 'open') {
      emit('notifications:toast', {
        title: 'Demo',
        body: `Would open a terminal: ${[command, ...args].join(' ').slice(0, 200)}`
      })
    }
    // herdr "fails", so the flow takes its plain-terminal path and asks for one `open`.
    return command === 'open'
      ? { exitCode: 0, stdout: '', stderr: '' }
      : { exitCode: 1, stdout: '', stderr: 'demo mode' }
  }
}

/** Every notification becomes a toast in the open pages: there is no OS notification here. */
export function toastNotifier(emit: Emit): Notifier {
  return new Notifier({
    createNotification: () => {
      throw new Error('Browser mode has no OS notifications')
    },
    window: () => ({ isFocused: () => true, reveal: () => {}, send: emit })
  })
}

export function appVersion(appPath: string): string {
  const pkg = JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8')) as {
    version?: string
  }
  return pkg.version ?? '0.0.0'
}

/** The no-op parts of a browser host: no Dock badge, menu bar, or open at login. */
export const noPresence: Pick<HostDeps, 'setOpenCount' | 'setOpenAtLogin'> = {
  setOpenCount: () => {},
  setOpenAtLogin: () => {}
}
