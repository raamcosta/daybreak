import { handle, type IpcMainLike } from '../ipc'

export interface AppInfo {
  getVersion(): string
}

/** The part of Electron's `shell` we use, so tests can pass a fake. */
export interface ShellLike {
  openExternal(url: string): Promise<void>
  /** Resolves with an error message, or an empty string on success. */
  openPath(path: string): Promise<string>
}

const EXTERNAL_PROTOCOLS = ['http:', 'https:']

export function registerAppIpc(ipcMain: IpcMainLike, app: AppInfo, shell: ShellLike): void {
  handle(ipcMain, 'app:getVersion', () => app.getVersion())
  handle(ipcMain, 'shell:openExternal', (url) => shell.openExternal(checkExternalUrl(url)))
  handle(ipcMain, 'shell:openPath', async (path) => {
    if (typeof path !== 'string' || path === '') throw new Error('Expected a path')
    const error = await shell.openPath(path)
    if (error) throw new Error(`Could not open ${path}: ${error}`)
  })
}

// Proposals come from Claude, so a link could point at any scheme (file:, a custom app handler).
function checkExternalUrl(url: unknown): string {
  let parsed: URL
  try {
    parsed = new URL(String(url))
  } catch {
    throw new Error(`Not a URL: ${String(url)}`)
  }
  if (!EXTERNAL_PROTOCOLS.includes(parsed.protocol)) {
    throw new Error(`Only http and https links can be opened, not ${parsed.protocol}`)
  }
  return parsed.toString()
}
