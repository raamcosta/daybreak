import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { IpcChannel, IpcEvent, IpcEventPayload, IpcRequest, IpcResponse } from '@shared/ipc'

export type IpcHandler<C extends IpcChannel> = (
  request: IpcRequest<C>
) => IpcResponse<C> | Promise<IpcResponse<C>>

/** The part of Electron's ipcMain we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void
}

export function handle<C extends IpcChannel>(
  ipcMain: IpcMainLike,
  channel: C,
  handler: IpcHandler<C>
): void {
  ipcMain.handle(channel, (_event, request) => handler(request as IpcRequest<C>))
}

export function send<E extends IpcEvent>(
  webContents: WebContents,
  event: E,
  payload: IpcEventPayload<E>
): void {
  webContents.send(event, payload)
}
