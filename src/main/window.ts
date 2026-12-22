import { BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { send } from './ipc'

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 800,
    minHeight: 500,
    show: false,
    titleBarStyle: 'hidden',
    // Where macOS puts them in a window with a toolbar. The rail is 94 pt wide at any
    // zoom: the lights plus this inset on both sides (60 pt + 2 × 17).
    trafficLightPosition: { x: 17, y: 17 },
    // Matches --rail so there is no white flash before the page paints.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141416' : '#ececee',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  window.on('ready-to-show', () => window.show())
  window.on('focus', () => send(window.webContents, 'app:focusChanged', { focused: true }))
  window.on('blur', () => send(window.webContents, 'app:focusChanged', { focused: false }))

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}
