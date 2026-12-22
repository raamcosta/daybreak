export interface QuitApp {
  on(event: 'will-quit', listener: (event: { preventDefault(): void }) => void): void
  quit(): void
}

/** How long a quit waits for the last writes (the Board's day file) before it goes on anyway. */
export const QUIT_WAIT_MS = 2000

/**
 * On quit, runs `stop` once and holds the quit until the promise it returns
 * settles, or `timeoutMs` passes. `stop` should do its quick work at once,
 * so only the last async write is waited for.
 */
export function finishBeforeQuit(app: QuitApp, stop: () => Promise<void>, timeoutMs: number): void {
  let stopping = false
  app.on('will-quit', (event) => {
    if (stopping) return
    stopping = true
    event.preventDefault()
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
    const done = Promise.resolve()
      .then(stop)
      .catch((error: unknown) => console.error('Could not finish before quitting', error))
    void Promise.race([done, timeout]).then(() => {
      clearTimeout(timer)
      app.quit()
    })
  })
}
