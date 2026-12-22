import type { PaneDividerHandle } from '@renderer/lib/usePaneWidth'
import { cn } from '@renderer/lib/utils'

/**
 * The thin line between two side-by-side panes. Drag it, or focus it and use the arrow keys, to
 * change the width of the pane from `usePaneWidth`. A double-click puts the default width back.
 */
export function PaneDivider({
  divider,
  label
}: {
  divider: PaneDividerHandle
  label: string
}): React.JSX.Element {
  const { width, size, dragging, ...handlers } = divider
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={size.min}
      aria-valuemax={size.max}
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging || undefined}
      {...handlers}
      className={cn(
        'relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-border outline-none select-none',
        // A wider invisible hit area, so the 1px line is easy to grab. It must not count as the
        // window's drag area where it crosses the title bar, or Electron would move the window.
        "[-webkit-app-region:no-drag] before:absolute before:inset-y-0 before:-right-1 before:-left-1 before:content-[''] before:[-webkit-app-region:no-drag]",
        'after:absolute after:inset-y-0 after:-right-px after:-left-px after:bg-transparent after:transition-colors',
        // The delay keeps the highlight from flashing while the mouse just passes over.
        'hover:after:bg-info/50 hover:after:delay-150 focus-visible:after:bg-info/70 data-dragging:after:bg-info/70'
      )}
    />
  )
}
