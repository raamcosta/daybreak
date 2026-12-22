export interface DockLike {
  setBadgeCount(count: number): void
}

export interface TrayTitleLike {
  setTitle(title: string): void
}

/** Shows the number of open items on the Dock icon and in the menu bar. */
export function createOpenCount(dock: DockLike, tray: TrayTitleLike): (count: number) => void {
  return (count) => {
    const shown = Math.max(0, Math.floor(count))
    dock.setBadgeCount(shown)
    tray.setTitle(shown === 0 ? '' : String(shown))
  }
}
