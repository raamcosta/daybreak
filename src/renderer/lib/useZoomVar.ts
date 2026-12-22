import { useEffect } from 'react'

/**
 * Sets `--zoom` on the page to its zoom factor (⌘+ / ⌘−), so a size can stay the same in
 * real points. The macOS traffic lights do not zoom, and the rail must keep fitting them.
 */
export function useZoomVar(): void {
  useEffect(() => {
    // A browser has no traffic lights, so there is nothing to keep fitting.
    const zoom = window.daybreakZoom
    if (!zoom) return
    const root = document.documentElement
    const update = (): void => {
      const factor = zoom.factor()
      if (Number.isFinite(factor) && factor > 0) root.style.setProperty('--zoom', factor.toFixed(3))
    }
    update()
    // Zooming changes the page width in CSS pixels, so it fires 'resize'.
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
}
