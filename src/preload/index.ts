import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from 'electron'
import { isIpcChannel, isIpcEvent, type DaybreakApi } from '@shared/ipc'

// The renderer gets only these two functions, never ipcRenderer itself, and
// only for channel names listed in src/shared/ipc.ts.
const api: DaybreakApi = {
  invoke(channel, ...args) {
    if (!isIpcChannel(channel)) {
      return Promise.reject(new Error(`Unknown IPC channel: ${channel}`))
    }
    return ipcRenderer.invoke(channel, ...args)
  },
  on(event, listener) {
    if (!isIpcEvent(event)) {
      throw new Error(`Unknown IPC event: ${event}`)
    }
    const wrapped = (_: IpcRendererEvent, payload: Parameters<typeof listener>[0]): void =>
      listener(payload)
    ipcRenderer.on(event, wrapped)
    return () => {
      ipcRenderer.removeListener(event, wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('daybreak', api)
// The page can't tell its zoom exactly: its outer width lags behind while the window resizes.
contextBridge.exposeInMainWorld('daybreakZoom', { factor: () => webFrame.getZoomFactor() })
