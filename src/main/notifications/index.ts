import { app, Menu, nativeImage, Notification, Tray, type BrowserWindow } from 'electron'
import { send } from '../ipc'
import { hideOnClose } from './keepAlive'
import { isOpenAtLogin, setOpenAtLogin } from './loginItem'
import { Notifier, type NotifierWindow } from './notifier'
import { createOpenCount } from './openCount'
import { drawTrayIcon } from './trayIcon'
import { trayMenuTemplate } from './trayMenu'

export { Notifier, failedText, waitingText, type FailedRun, type WaitingRun } from './notifier'

export interface Presence {
  notifier: Notifier
  /** Number of open items, shown on the Dock badge and in the menu bar. */
  setOpenCount(count: number): void
  isOpenAtLogin(): boolean
  setOpenAtLogin(enabled: boolean): void
  revealWindow(): void
}

/** Wires notifications, Dock badge, menu bar icon and open-at-login to Electron. */
export function setupPresence(getWindow: () => BrowserWindow): Presence {
  const revealWindow = (): void => {
    const window = getWindow()
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  const notifierWindow = (): NotifierWindow => {
    const window = getWindow()
    return {
      isFocused: () => window.isVisible() && window.isFocused(),
      reveal: revealWindow,
      send: (event, payload) => send(window.webContents, event, payload)
    }
  }

  const notifier = new Notifier({
    createNotification: (options) => new Notification(options),
    window: notifierWindow
  })

  const icon = nativeImage.createFromBitmap(drawTrayIcon(32), {
    width: 32,
    height: 32,
    scaleFactor: 2
  })
  icon.setTemplateImage(true)
  const tray = new Tray(icon)
  tray.setToolTip('Daybreak')
  tray.setContextMenu(
    Menu.buildFromTemplate(trayMenuTemplate({ open: revealWindow, quit: () => app.quit() }))
  )

  hideOnClose(getWindow(), app)

  return {
    notifier,
    setOpenCount: createOpenCount(app, tray),
    isOpenAtLogin: () => isOpenAtLogin(app),
    setOpenAtLogin: (enabled) => setOpenAtLogin(app, enabled),
    revealWindow
  }
}
