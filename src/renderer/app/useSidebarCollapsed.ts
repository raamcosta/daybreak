import { useCallback, useState } from 'react'
import type { RailScreen } from './navigation'

/** localStorage key: a JSON object from rail screen to `true` (collapsed) or `false` (open). */
export const SIDEBAR_STORAGE_KEY = 'daybreak.sidebarCollapsed'

type Saved = Partial<Record<RailScreen, boolean>>

/** Only Today and the Board have their own sidebar sections, so the others start collapsed. */
function collapsedByDefault(screen: RailScreen): boolean {
  return screen !== 'today' && screen !== 'board'
}

function readSaved(): Saved {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SIDEBAR_STORAGE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Saved) : {}
  } catch {
    return {}
  }
}

function writeSaved(saved: Saved): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // Storage can be full or blocked; the choice then lasts until the app quits.
  }
}

/**
 * Whether the sidebar is collapsed on `screen`, remembered per screen across
 * restarts. Read synchronously on first render so the layout does not jump.
 */
export function useSidebarCollapsed(screen: RailScreen): [boolean, () => void] {
  const [saved, setSaved] = useState(readSaved)
  const collapsed = saved[screen] ?? collapsedByDefault(screen)
  const toggle = useCallback(() => {
    setSaved((current) => {
      const next = { ...current, [screen]: !(current[screen] ?? collapsedByDefault(screen)) }
      writeSaved(next)
      return next
    })
  }, [screen])
  return [collapsed, toggle]
}
