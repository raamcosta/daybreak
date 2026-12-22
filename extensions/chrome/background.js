// Sends the active tab of the focused Chrome window to Daybreak. Incognito tabs are never sent.
import { DEBOUNCE_MS, TOKEN_HEADER, endpoint, readOptions, sameState, tabState } from './state.js'

/** The last state Daybreak got. In session storage, since the worker sleeps and forgets. */
const LAST_SENT = 'lastSent'

/**
 * Daybreak forgets the extension when it restarts, and hears nothing while I
 * stay on one tab. So the extension checks in this often: Daybreak then knows
 * it's set up, and gets the current tab back after a restart.
 */
const HEARTBEAT_MINUTES = 1
const HEARTBEAT = 'heartbeat'

/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer

function schedule() {
  clearTimeout(timer)
  timer = setTimeout(() => void sendCurrent(), DEBOUNCE_MS)
}

async function currentState() {
  try {
    const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] })
    if (!window.focused || window.id === undefined) return null
    const [tab] = await chrome.tabs.query({ active: true, windowId: window.id })
    return tabState(window, tab)
  } catch {
    // No normal window is open.
    return null
  }
}

/** @param {{ always?: boolean }} [how] `always`: send even what Daybreak got last time. */
async function sendCurrent(how = {}) {
  const options = readOptions(await chrome.storage.local.get(['token', 'port']))
  if (!options.token) return
  const state = await currentState()
  if (!state) {
    if (how.always) await post(options, 'check')
    return
  }
  const { [LAST_SENT]: lastSent } = await chrome.storage.session.get(LAST_SENT)
  if (!how.always && sameState(state, lastSent)) return
  const response = await post(options, 'tab', state)
  // Not saved on failure, so the next change sends the latest state again.
  if (response?.ok) await chrome.storage.session.set({ [LAST_SENT]: state })
}

/**
 * @param {{ token: string, port: number }} options
 * @param {'tab' | 'check'} path
 * @param {unknown} [body]
 */
async function post(options, path, body) {
  try {
    return await fetch(endpoint(options.port, path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TOKEN_HEADER]: options.token },
      body: body === undefined ? '' : JSON.stringify(body)
    })
  } catch {
    // Daybreak isn't running. That's fine: the next change or check-in tries again.
    return null
  }
}

chrome.alarms.create(HEARTBEAT, { periodInMinutes: HEARTBEAT_MINUTES })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HEARTBEAT) void sendCurrent({ always: true })
})

chrome.tabs.onActivated.addListener(schedule)
chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
  if (tab.active && (change.url !== undefined || change.title !== undefined)) schedule()
})
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) schedule()
})
chrome.runtime.onStartup.addListener(schedule)
chrome.runtime.onInstalled.addListener(schedule)
chrome.storage.onChanged.addListener((_changes, area) => {
  // New options: send the current tab again, so a fixed token shows up at once.
  if (area === 'local') {
    void chrome.storage.session.remove(LAST_SENT).then(schedule)
  }
})
chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage())
