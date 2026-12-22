import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcMainLike } from '../ipc'
import { registerAppIpc, type ShellLike } from './ipc'

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

function fakeIpcMain(): IpcMainLike & { invoke(channel: string, ...args: unknown[]): unknown } {
  const listeners = new Map<string, Listener>()
  return {
    handle(channel, listener) {
      listeners.set(channel, listener)
    },
    invoke(channel, ...args) {
      const listener = listeners.get(channel)
      if (!listener) throw new Error(`No handler for ${channel}`)
      return listener({} as IpcMainInvokeEvent, ...args)
    }
  }
}

function fakeShell(openPathError = ''): ShellLike & {
  openExternal: ReturnType<typeof vi.fn>
  openPath: ReturnType<typeof vi.fn>
} {
  return {
    openExternal: vi.fn(async () => {}),
    openPath: vi.fn(async () => openPathError)
  }
}

describe('app IPC', () => {
  it('answers app:getVersion with the app version', async () => {
    const ipcMain = fakeIpcMain()
    registerAppIpc(ipcMain, { getVersion: () => '1.2.3' }, fakeShell())

    expect(await ipcMain.invoke('app:getVersion')).toBe('1.2.3')
  })

  it('opens http and https links in the browser and refuses other schemes', async () => {
    const ipcMain = fakeIpcMain()
    const shell = fakeShell()
    registerAppIpc(ipcMain, { getVersion: () => '' }, shell)

    await ipcMain.invoke('shell:openExternal', 'https://example.com/pr/12')
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/pr/12')

    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
      await expect(
        Promise.resolve().then(() => ipcMain.invoke('shell:openExternal', url))
      ).rejects.toThrow()
    }
    expect(shell.openExternal).toHaveBeenCalledTimes(1)
  })

  it('opens files and reports when the OS cannot', async () => {
    const ipcMain = fakeIpcMain()
    const ok = fakeShell()
    registerAppIpc(ipcMain, { getVersion: () => '' }, ok)
    await ipcMain.invoke('shell:openPath', '/tmp/note.md')
    expect(ok.openPath).toHaveBeenCalledWith('/tmp/note.md')

    const failing = fakeIpcMain()
    registerAppIpc(failing, { getVersion: () => '' }, fakeShell('No application'))
    await expect(
      Promise.resolve().then(() => failing.invoke('shell:openPath', '/tmp/x.weird'))
    ).rejects.toThrow('No application')
  })
})
