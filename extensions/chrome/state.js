// The extension's pure logic, kept apart from the `chrome` APIs so Daybreak's tests can import it.

/** Where Daybreak listens when no port is set. Keep in step with `chromePort` in Board settings. */
export const DEFAULT_PORT = 47613
/** Tab events come in bursts (a page load changes the URL, then the title); wait for the last one. */
export const DEBOUNCE_MS = 300
/** The header Daybreak reads the token from. */
export const TOKEN_HEADER = 'X-Daybreak-Token'

/**
 * @typedef {{ tabId: number, windowId: number, url: string, title: string }} TabState
 * @typedef {{ id?: number, type?: string, incognito: boolean }} WindowLike
 * @typedef {{ id?: number, windowId: number, url?: string, title?: string, incognito: boolean }} TabLike
 * @typedef {{ token: string, port: number }} Options
 */

/**
 * What to send for the active tab of the focused window, or null when there is
 * nothing to send: no normal window, an incognito window or tab, or a tab
 * without an id.
 * @param {WindowLike | null | undefined} window
 * @param {TabLike | null | undefined} tab
 * @returns {TabState | null}
 */
export function tabState(window, tab) {
  if (!window || !tab) return null
  if (window.type !== 'normal' || window.incognito || tab.incognito) return null
  if (typeof tab.id !== 'number' || tab.id < 0) return null
  return { tabId: tab.id, windowId: tab.windowId, url: tab.url ?? '', title: tab.title ?? '' }
}

/**
 * True when both say the same thing, so the second one need not be sent.
 * @param {TabState | null | undefined} a
 * @param {TabState | null | undefined} b
 * @returns {boolean}
 */
export function sameState(a, b) {
  if (!a || !b) return false
  return a.tabId === b.tabId && a.windowId === b.windowId && a.url === b.url && a.title === b.title
}

/**
 * The saved options, with the defaults filled in.
 * @param {{ token?: unknown, port?: unknown }} stored
 * @returns {Options}
 */
export function readOptions(stored) {
  const token = typeof stored.token === 'string' ? stored.token.trim() : ''
  const port = Number(stored.port)
  const valid = Number.isInteger(port) && port >= 1024 && port <= 65535
  return { token, port: valid ? port : DEFAULT_PORT }
}

/**
 * The URL of one of Daybreak's endpoints.
 * @param {number} port
 * @param {'tab' | 'check'} path
 * @returns {string}
 */
export function endpoint(port, path) {
  return `http://127.0.0.1:${port}/${path}`
}
