// The options page: saves the token and port, then checks them with Daybreak.
import { TOKEN_HEADER, endpoint, readOptions } from './state.js'

const tokenInput = /** @type {HTMLInputElement} */ (document.getElementById('token'))
const portInput = /** @type {HTMLInputElement} */ (document.getElementById('port'))
const result = /** @type {HTMLElement} */ (document.getElementById('result'))
const saveButton = /** @type {HTMLButtonElement} */ (document.getElementById('save'))

/** @param {string} text */
function show(text) {
  result.textContent = text
}

/** @param {{ token: string, port: number }} options */
async function check(options) {
  if (!options.token) return show('Paste the token first.')
  try {
    const response = await fetch(endpoint(options.port, 'check'), {
      method: 'POST',
      headers: { [TOKEN_HEADER]: options.token }
    })
    if (response.ok) return show('Saved. Daybreak can see your tabs now.')
    if (response.status === 401) return show('Saved, but Daybreak says the token is wrong.')
    show(`Saved, but Daybreak answered ${response.status}.`)
  } catch {
    show(`Saved, but Daybreak is not answering on port ${options.port}. Is it running?`)
  }
}

async function load() {
  const options = readOptions(await chrome.storage.local.get(['token', 'port']))
  tokenInput.value = options.token
  portInput.value = String(options.port)
}

saveButton.addEventListener('click', async () => {
  const options = readOptions({ token: tokenInput.value, port: portInput.value })
  portInput.value = String(options.port)
  await chrome.storage.local.set(options)
  await check(options)
})

void load()
