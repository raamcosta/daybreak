import type { IpcMainInvokeEvent } from 'electron'
import { isIpcChannel } from '@shared/ipc'
import type { IpcMainLike } from '../main/ipc'

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

/**
 * Stands in for Electron's ipcMain. Handlers still register through
 * `handle()`, so the channel list stays the one in src/shared/ipc.ts.
 */
export class HandlerRegistry implements IpcMainLike {
  private readonly listeners = new Map<string, Listener>()

  handle(channel: string, listener: Listener): void {
    if (!isIpcChannel(channel)) throw new Error(`Unknown IPC channel: ${channel}`)
    if (this.listeners.has(channel)) throw new Error(`${channel} already has a handler`)
    this.listeners.set(channel, listener)
  }

  channels(): string[] {
    return [...this.listeners.keys()]
  }

  async invoke(channel: string, args: unknown[]): Promise<unknown> {
    const listener = isIpcChannel(channel) ? this.listeners.get(channel) : undefined
    if (!listener) throw new Error(`Unknown IPC channel: ${channel}`)
    // Handlers registered through handle() never read the event.
    return listener({} as IpcMainInvokeEvent, ...args)
  }
}
