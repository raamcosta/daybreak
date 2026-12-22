import type { ReactNode } from 'react'
import { ScrollArea } from '@renderer/components/ui/scroll-area'
import { FindField, type SidebarFind } from './FindField'

/** The sidebar frame: app name, Find (on screens that can filter), the screen's own sections, and a footer. */
export function Sidebar({
  children,
  footer,
  find
}: {
  children: ReactNode
  footer?: ReactNode
  find?: SidebarFind
}): React.JSX.Element {
  return (
    <aside className="flex min-w-0 flex-1 flex-col bg-surface">
      <div className="flex h-13 shrink-0 items-center px-3 [-webkit-app-region:drag]">
        <h1 className="text-base font-bold">Daybreak</h1>
      </div>
      {find && (
        <div className="px-3 py-2">
          <FindField find={find} />
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">{children}</ScrollArea>
      {footer && <footer className="border-t">{footer}</footer>}
    </aside>
  )
}
