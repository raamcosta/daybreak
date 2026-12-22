import { BROWSER_META_NAME, type BrowserConfig } from '@shared/bridge'

/** The browser-mode settings the server writes into index.html, or null in Electron. */
export function browserConfig(doc: Document = document): BrowserConfig | null {
  const content = doc.querySelector(`meta[name="${BROWSER_META_NAME}"]`)?.getAttribute('content')
  if (!content) return null
  try {
    return JSON.parse(content) as BrowserConfig
  } catch {
    return null
  }
}
