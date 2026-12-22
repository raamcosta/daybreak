import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, nativeTheme, screen, shell, type Rectangle } from 'electron'
import { is } from '@electron-toolkit/utils'
import { send } from '../ipc'
import type { InspectorHost, Logger } from './types'

/** The renderer shows the Board events screen alone for this hash. */
export const INSPECTOR_HASH = 'board-events'
const BOUNDS_FILE = 'events-window.json'

/**
 * The Board events window: one at most, so a second open brings it to the
 * front. It keeps its size and place between opens, in the Board's folder.
 */
export function inspectorWindowHost(dataDir: string, log: Logger): InspectorHost {
  let window: BrowserWindow | null = null
  const boundsPath = join(dataDir, BOUNDS_FILE)
  const alive = (): BrowserWindow | null => (window && !window.isDestroyed() ? window : null)

  const open = (): boolean => {
    const existing = alive()
    if (existing) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return true
    }
    const made = new BrowserWindow({
      ...savedBounds(boundsPath),
      minWidth: 420,
      minHeight: 360,
      title: 'Board events',
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#141416' : '#ffffff',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    made.on('ready-to-show', () => made.show())
    made.on('close', () => {
      try {
        writeFileSync(boundsPath, JSON.stringify(made.getBounds()))
      } catch (error) {
        log.warn('Could not save where the Board events window was', error)
      }
    })
    made.on('closed', () => {
      if (window === made) window = null
    })
    made.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
      return { action: 'deny' }
    })
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      void made.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${INSPECTOR_HASH}`)
    } else {
      void made.loadFile(join(__dirname, '../renderer/index.html'), { hash: INSPECTOR_HASH })
    }
    window = made
    return true
  }

  return {
    open,
    active: () => {
      const current = alive()
      return !!current && !current.webContents.isLoading()
    },
    push: (update) => {
      const current = alive()
      if (current) send(current.webContents, 'board:inspector', update)
    }
  }
}

/** The last size and place, if it still fits on a screen; else a size on the right of the main screen. */
function savedBounds(path: string): Partial<Rectangle> & { width: number; height: number } {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as Rectangle
    const fits = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return (
        saved.x >= area.x - 50 &&
        saved.y >= area.y - 50 &&
        saved.x + 100 <= area.x + area.width &&
        saved.y + 100 <= area.y + area.height
      )
    })
    if (fits && saved.width > 0 && saved.height > 0) return saved
  } catch {
    // Never opened before, or the file is unreadable: use the default.
  }
  const area = screen.getPrimaryDisplay().workArea
  const width = 520
  const height = Math.min(900, area.height)
  return { width, height, x: area.x + area.width - width, y: area.y }
}
