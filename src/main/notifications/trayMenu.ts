export interface TrayMenuEntry {
  label?: string
  type?: 'separator'
  click?: () => void
}

export function trayMenuTemplate(actions: { open(): void; quit(): void }): TrayMenuEntry[] {
  return [
    { label: 'Open Daybreak', click: actions.open },
    { type: 'separator' },
    { label: 'Quit Daybreak', click: actions.quit }
  ]
}
