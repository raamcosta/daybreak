import { useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'

export interface PaneSize {
  /** Saved under `daybreak.pane.<key>` in localStorage. */
  key: string
  defaultWidth: number
  min: number
  max: number
  /** Room the panes next to it always keep, so this one can't take the whole window. */
  keep: number
  /** The side of the pane its divider is on. Dragging away from the pane makes it wider. */
  edge: 'left' | 'right'
}

export interface PaneDividerHandle {
  width: number
  size: PaneSize
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  onDoubleClick: () => void
  dragging: boolean
}

export interface PaneWidth {
  pane: { ref: (node: HTMLElement | null) => void; style: CSSProperties }
  divider: PaneDividerHandle
}

const STEP = 16
const BIG_STEP = 64

export function paneStorageKey(key: string): string {
  return `daybreak.pane.${key}`
}

function clamp(width: number, size: PaneSize): number {
  return Math.round(Math.min(size.max, Math.max(size.min, width)))
}

function readWidth(size: PaneSize): number {
  try {
    const saved = Number(localStorage.getItem(paneStorageKey(size.key)))
    return saved > 0 ? clamp(saved, size) : size.defaultWidth
  } catch {
    return size.defaultWidth
  }
}

function saveWidth(size: PaneSize, width: number | undefined): void {
  try {
    if (width === undefined) localStorage.removeItem(paneStorageKey(size.key))
    else localStorage.setItem(paneStorageKey(size.key), String(width))
  } catch {
    // A full or blocked storage only costs the saved width.
  }
}

/** A pane width the user can change with a divider, saved across restarts. */
export function usePaneWidth(size: PaneSize): PaneWidth {
  // Read in the initializer, so the first paint already has the saved width.
  const [width, setWidth] = useState(() => readWidth(size))
  const [dragging, setDragging] = useState(false)
  const ref = useRef<HTMLElement | null>(null)
  const drag = useRef<{ startX: number; startWidth: number; width: number } | undefined>(undefined)
  const direction = size.edge === 'right' ? 1 : -1

  const commit = (next: number): void => {
    const clamped = clamp(next, size)
    setWidth(clamped)
    saveWidth(size, clamped)
  }

  const onPointerDown = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    // Start from what is on screen: the CSS cap from `keep` can make the pane narrower than its width.
    const shown = ref.current?.getBoundingClientRect().width
    const startWidth = shown ? Math.min(width, Math.round(shown)) : width
    drag.current = { startX: event.clientX, startWidth, width: startWidth }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDragging(true)
  }

  const onPointerMove = (event: PointerEvent<HTMLElement>): void => {
    const current = drag.current
    if (!current) return
    current.width = clamp(current.startWidth + (event.clientX - current.startX) * direction, size)
    // Straight to the page: state would draw the whole screen again on every move. The release saves it.
    if (ref.current) ref.current.style.width = `${current.width}px`
    event.currentTarget.setAttribute('aria-valuenow', String(current.width))
  }

  const onPointerUp = (event: PointerEvent<HTMLElement>): void => {
    const current = drag.current
    if (!current) return
    drag.current = undefined
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    setDragging(false)
    commit(current.width)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const step = event.shiftKey ? BIG_STEP : STEP
    const keys: Record<string, number> = {
      ArrowRight: width + step * direction,
      ArrowLeft: width - step * direction,
      Home: size.min,
      End: size.max
    }
    const next = keys[event.key]
    if (next === undefined) return
    event.preventDefault()
    commit(next)
  }

  const onDoubleClick = (): void => {
    setWidth(size.defaultWidth)
    saveWidth(size, undefined)
  }

  return {
    pane: {
      ref: (node) => {
        ref.current = node
      },
      style: { width, maxWidth: `calc(100% - ${size.keep}px)` }
    },
    divider: {
      width,
      size,
      dragging,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      // Ends the drag when the window loses the pointer before the button comes up.
      onLostPointerCapture: onPointerUp,
      onKeyDown,
      onDoubleClick
    }
  }
}
