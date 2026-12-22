export interface LoginItemApp {
  isPackaged: boolean
  getLoginItemSettings(): { openAtLogin: boolean }
  setLoginItemSettings(settings: { openAtLogin: boolean }): void
}

export function isOpenAtLogin(app: LoginItemApp): boolean {
  return app.getLoginItemSettings().openAtLogin
}

export function setOpenAtLogin(app: LoginItemApp, enabled: boolean): void {
  // A dev build would register the bare Electron binary as a login item.
  if (!app.isPackaged) return
  app.setLoginItemSettings({ openAtLogin: enabled })
}
