import { describe, expect, it } from 'vitest'
import { hideOnClose } from './keepAlive'
import { isOpenAtLogin, setOpenAtLogin, type LoginItemApp } from './loginItem'
import { createOpenCount } from './openCount'
import { drawTrayIcon } from './trayIcon'
import { trayMenuTemplate } from './trayMenu'

describe('open count', () => {
  it('shows the count on the Dock badge and in the menu bar', () => {
    const badges: number[] = []
    const titles: string[] = []
    const setOpenCount = createOpenCount(
      { setBadgeCount: (count) => badges.push(count) },
      { setTitle: (title) => titles.push(title) }
    )

    setOpenCount(5)
    setOpenCount(0)

    expect(badges).toEqual([5, 0])
    expect(titles).toEqual(['5', ''])
  })
})

describe('tray menu', () => {
  it('opens the window and quits the app', () => {
    const calls: string[] = []
    const menu = trayMenuTemplate({
      open: () => calls.push('open'),
      quit: () => calls.push('quit')
    })

    expect(menu.map((entry) => entry.label ?? entry.type)).toEqual([
      'Open Daybreak',
      'separator',
      'Quit Daybreak'
    ])
    menu.forEach((entry) => entry.click?.())
    expect(calls).toEqual(['open', 'quit'])
  })
})

describe('tray icon', () => {
  it('draws an opaque shape on a transparent background', () => {
    const bitmap = drawTrayIcon(32)
    const alphas = Array.from({ length: 32 * 32 }, (_, i) => bitmap[i * 4 + 3])

    expect(bitmap).toHaveLength(32 * 32 * 4)
    expect(alphas).toContain(255)
    expect(alphas).toContain(0)
    expect(alphas[0]).toBe(0)
  })
})

describe('open at login', () => {
  function fakeApp(isPackaged: boolean): LoginItemApp {
    let openAtLogin = false
    return {
      isPackaged,
      getLoginItemSettings: () => ({ openAtLogin }),
      setLoginItemSettings: (settings) => {
        openAtLogin = settings.openAtLogin
      }
    }
  }

  it('turns on and off in a packaged app', () => {
    const app = fakeApp(true)

    setOpenAtLogin(app, true)
    expect(isOpenAtLogin(app)).toBe(true)

    setOpenAtLogin(app, false)
    expect(isOpenAtLogin(app)).toBe(false)
  })

  it('leaves login items alone in a dev build', () => {
    const app = fakeApp(false)

    setOpenAtLogin(app, true)
    expect(isOpenAtLogin(app)).toBe(false)
  })
})

describe('hideOnClose', () => {
  function setup(): {
    close(): boolean
    quit(): void
    hidden: () => number
  } {
    let onClose: (event: { preventDefault(): void }) => void = () => {}
    let onQuit = (): void => {}
    let hides = 0
    hideOnClose(
      {
        on: (_event, listener) => {
          onClose = listener
        },
        hide: () => {
          hides++
        }
      },
      {
        on: (_event, listener) => {
          onQuit = listener
        }
      }
    )
    return {
      close() {
        let prevented = false
        onClose({ preventDefault: () => (prevented = true) })
        return prevented
      },
      quit: () => onQuit(),
      hidden: () => hides
    }
  }

  it('hides the window instead of closing it', () => {
    const window = setup()

    expect(window.close()).toBe(true)
    expect(window.hidden()).toBe(1)
  })

  it('lets the window close when the app quits', () => {
    const window = setup()

    window.quit()
    expect(window.close()).toBe(false)
    expect(window.hidden()).toBe(0)
  })
})
