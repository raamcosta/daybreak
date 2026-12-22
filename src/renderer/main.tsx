import './styles/globals.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { BoardEventsWindow } from './features/board/events/BoardEventsWindow'
import { isBoardEventsWindow } from './features/board/events/openBoardEvents'
import { BrowserFrame } from './components/shell/BrowserFrame'
import { installBrowserBridge } from './lib/browserBridge'
import { followSystemTheme } from './lib/theme'

// Before React mounts: every screen calls window.daybreak on its first render.
const browser = installBrowserBridge()
followSystemTheme()

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

const page = isBoardEventsWindow(window.location) ? <BoardEventsWindow /> : <App />

createRoot(root).render(
  <StrictMode>
    {browser ? (
      <BrowserFrame demo={browser.demo} hasToken={browser.hasToken}>
        {page}
      </BrowserFrame>
    ) : (
      page
    )}
  </StrictMode>
)
