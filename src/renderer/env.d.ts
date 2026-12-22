import type { DaybreakApi } from '@shared/ipc'

declare global {
  interface Window {
    daybreak: DaybreakApi
    /** Only in Electron. */
    daybreakZoom?: { factor: () => number }
  }
}
