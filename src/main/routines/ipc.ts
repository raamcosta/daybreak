import { z } from 'zod'
import { handle, type IpcMainLike } from '../ipc'
import type { RoutinesRepo } from './repo'

export function registerRoutinesIpc(ipcMain: IpcMainLike, repo: RoutinesRepo): void {
  handle(ipcMain, 'routines:list', () => repo.listRoutines())
  handle(ipcMain, 'routines:folder', () => repo.root)
  handle(ipcMain, 'sources:list', () => repo.listSources())
  handle(ipcMain, 'routines:setPaused', (request) => {
    const { routineId, paused } = SetPausedRequest.parse(request)
    return repo.setRoutinePaused(routineId, paused)
  })
  handle(
    ipcMain,
    'sources:latestData',
    async (sourceId) => (await repo.latestData(String(sourceId))) ?? null
  )
}

const SetPausedRequest = z.object({ routineId: z.string(), paused: z.boolean() })
