import { join } from 'path'
import { app, ipcMain, nativeImage, powerMonitor, shell } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { devFile, electronPaths } from './appFiles'
import {
  boardEngine,
  consoleLogger,
  defaultCollectors,
  herdrBackendLink,
  t3ProjectsLink
} from './board'
import { inspectorWindowHost } from './board/inspectorWindow'
import { createPollHost } from './board/collectors/poller'
import { send } from './ipc'
import { setupPresence } from './notifications'
import { createMainWindow } from './window'
import { finishBeforeQuit, QUIT_WAIT_MS } from './quitWait'
import { forgetLaunchTerminal } from './terminalEnv'
import { wireApp } from './wiring'

forgetLaunchTerminal(process.env)

// Pin userData first: it was chosen from the package name, and setName must not move it.
app.setPath('userData', app.getPath('userData'))
app.setName('Daybreak')

void app.whenReady().then(() => {
  const paths = electronPaths(app)
  electronApp.setAppUserModelId('com.rafaelcosta.daybreak')
  if (!app.isPackaged && app.dock) {
    // Dev runs from Electron.app, whose icon is Electron's unless the postinstall patch ran.
    const icon = nativeImage.createFromPath(devFile(paths, 'resources/icon.png'))
    if (!icon.isEmpty()) app.dock.setIcon(icon)
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  const mainWindow = createMainWindow()
  const presence = setupPresence(() => mainWindow)

  const boardDir = join(app.getPath('userData'), 'board')
  const boardPolls = createPollHost()
  const herdrBackend = herdrBackendLink()
  // A Claude Code hook writes each T3 thread's session here.
  const t3 = {
    projects: t3ProjectsLink(),
    sessionsDir: join(app.getPath('userData'), 't3-sessions')
  }
  const wired = wireApp({
    ipc: ipcMain,
    emit: (event, payload) => send(mainWindow.webContents, event, payload),
    app,
    shell,
    notifier: presence.notifier,
    setOpenCount: (count) => presence.setOpenCount(count),
    setOpenAtLogin: (enabled) => presence.setOpenAtLogin(enabled),
    power: powerMonitor,
    paths,
    nodePath: process.execPath,
    board: {
      dataDir: boardDir,
      power: powerMonitor,
      collectors: defaultCollectors({
        dataDir: boardDir,
        app: paths,
        polls: boardPolls,
        herdrBackend,
        t3Projects: t3.projects,
        t3SessionsDir: t3.sessionsDir
      }),
      engine: boardEngine({
        reasoner: { polls: boardPolls },
        herdrBackend: () => herdrBackend.current()
      }),
      inspector: inspectorWindowHost(boardDir, consoleLogger('events-window')),
      polls: boardPolls
    },
    boardPolls,
    herdrBackend,
    t3,
    controlSocket: join(app.getPath('userData'), 'control.sock')
  })

  app.on('activate', () => presence.revealWindow())
  // The rest stops at once; the quit only waits (briefly) for the Board's last day file.
  finishBeforeQuit(app, () => wired.dispose(), QUIT_WAIT_MS)
})
