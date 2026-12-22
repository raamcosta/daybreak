export interface KeepAliveWindow {
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): void
  hide(): void
}

export interface KeepAliveApp {
  on(event: 'before-quit', listener: () => void): void
}

/**
 * Hides the window instead of closing it, like other macOS apps, so the page
 * keeps running and the next open is instant. A real quit still closes it.
 */
export function hideOnClose(window: KeepAliveWindow, app: KeepAliveApp): void {
  let quitting = false
  app.on('before-quit', () => {
    quitting = true
  })
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
}
