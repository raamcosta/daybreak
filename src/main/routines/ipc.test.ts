import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IpcMainLike } from '../ipc'
import { registerRoutinesIpc } from './ipc'
import { RoutinesRepo } from './repo'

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

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daybreak-routines-ipc-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('routines IPC', () => {
  it('lists routines, sources and the latest source data from the folder', async () => {
    // No ensure(): the handlers only read, so git is not needed here.
    const repo = new RoutinesRepo({ root })
    const ipcMain = fakeIpcMain()
    registerRoutinesIpc(ipcMain, repo)
    await mkdir(join(root, 'routines', 'peek'), { recursive: true })
    await writeFile(
      join(root, 'routines', 'peek', 'routine.md'),
      '---\ntitle: Peek\ndescription: x\nschedule: { days: [mon], time: "08:00" }\nsteps:\n  - { id: report, type: report }\n---\n'
    )
    await repo.writeData('2026-11-05', 'github', '# Data')

    expect(await ipcMain.invoke('routines:list')).toMatchObject({
      entries: [{ id: 'peek', definition: { title: 'Peek' } }],
      errors: []
    })
    expect(await ipcMain.invoke('sources:list')).toEqual({ entries: [], errors: [] })
    expect(await ipcMain.invoke('sources:latestData', 'github')).toMatchObject({
      period: '2026-11-05',
      content: '# Data'
    })
    expect(await ipcMain.invoke('sources:latestData', 'slack')).toBeNull()
    expect(() => ipcMain.invoke('items:list')).toThrow('No handler')
  })
})
