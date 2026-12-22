import { useCallback, useState } from 'react'

/** localStorage key: a JSON object from a column or lane (`lane:focused`) to `true` when collapsed. */
export const BOARD_COLLAPSED_KEY = 'daybreak.board.collapsed'

type Saved = Record<string, boolean>

function readSaved(): Saved {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(BOARD_COLLAPSED_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Saved) : {}
  } catch {
    return {}
  }
}

function writeSaved(saved: Saved): void {
  try {
    localStorage.setItem(BOARD_COLLAPSED_KEY, JSON.stringify(saved))
  } catch {
    // Storage can be full or blocked; the choice then lasts until the app quits.
  }
}

/** Which Board columns and lanes are collapsed, remembered across restarts. Nothing is by default. */
export function useBoardCollapsed(): {
  isCollapsed: (part: string) => boolean
  toggle: (part: string) => void
} {
  const [saved, setSaved] = useState(readSaved)
  const isCollapsed = useCallback((part: string) => saved[part] === true, [saved])
  const toggle = useCallback((part: string) => {
    setSaved((current) => {
      const next = { ...current, [part]: !current[part] }
      writeSaved(next)
      return next
    })
  }, [])
  return { isCollapsed, toggle }
}
