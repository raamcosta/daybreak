import type { ReactNode } from 'react'
import { Badge } from '@renderer/components/ui/badge'

export interface BrowserFrameProps {
  demo: boolean
  hasToken: boolean
  children: ReactNode
}

/** A thin banner above the app, so it is always clear this is not the Electron app. */
export function BrowserFrame({ demo, hasToken, children }: BrowserFrameProps): React.JSX.Element {
  return (
    <div className="flex h-full flex-col">
      <div
        role="status"
        aria-label="Browser mode"
        className="flex h-6 shrink-0 items-center gap-2 border-b bg-rail px-3 text-2xs text-muted-foreground"
      >
        <Badge variant="info">Browser mode</Badge>
        {demo && <Badge variant="warning">Demo data</Badge>}
        {!hasToken && (
          <span className="text-error">No token: open the link the server printed.</span>
        )}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}
