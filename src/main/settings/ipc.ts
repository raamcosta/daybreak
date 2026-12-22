import { handle, type IpcMainLike } from '../ipc'
import type { SettingsStore } from './store'

export function registerSettingsIpc(ipcMain: IpcMainLike, store: SettingsStore): void {
  handle(ipcMain, 'settings:get', () => store.get())
  handle(ipcMain, 'settings:update', (patch) => store.update(patch))
}
