import { handle, type IpcMainLike } from '../ipc'
import type { Scheduler } from './scheduler'

export function registerSchedulerIpc(ipcMain: IpcMainLike, scheduler: Scheduler): void {
  handle(ipcMain, 'scheduler:status', () => scheduler.status())
}
