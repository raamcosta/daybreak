import { useEffect, type ReactNode } from 'react'
import { PanelLeft } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { usePaneWidth, type PaneSize } from '@renderer/lib/usePaneWidth'
import { FindField, type SidebarFind } from './FindField'
import { IconRail, type IconRailProps } from './IconRail'
import { PaneDivider } from './PaneDivider'
import { Sidebar } from './Sidebar'

const SIDEBAR_SIZE: PaneSize = {
  key: 'sidebar',
  defaultWidth: 240,
  min: 180,
  max: 400,
  keep: 480,
  edge: 'right'
}

export interface AppShellProps {
  rail: IconRailProps
  /** The screen's sidebar sections. */
  sidebar: ReactNode
  /** Always at the bottom of the sidebar, e.g. the runs status. */
  sidebarFooter?: ReactNode
  /** The footer's items in small form, at the bottom of the icon rail while the sidebar is collapsed. */
  railFooter?: ReactNode
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  /** The "Find…" field, for screens that filter by text. */
  find?: SidebarFind
  /** Shown in the title bar of the main area. */
  title?: ReactNode
  children: ReactNode
}

export function AppShell({
  rail,
  sidebar,
  sidebarFooter,
  railFooter,
  sidebarCollapsed,
  onToggleSidebar,
  find,
  title,
  children
}: AppShellProps): React.JSX.Element {
  const sidebarWidth = usePaneWidth(SIDEBAR_SIZE)
  useToggleShortcut(onToggleSidebar)
  return (
    <div className="flex h-full bg-rail">
      <IconRail {...rail} footer={sidebarCollapsed ? railFooter : undefined} />
      {!sidebarCollapsed && (
        <>
          <div {...sidebarWidth.pane} className="flex shrink-0">
            <Sidebar footer={sidebarFooter} find={find}>
              {sidebar}
            </Sidebar>
          </div>
          <PaneDivider divider={sidebarWidth.divider} label="Resize the sidebar" />
        </>
      )}
      <main className="flex min-w-0 flex-1 flex-col bg-background">
        <div className="flex h-13 shrink-0 items-center gap-2 border-b px-4 [-webkit-app-region:drag]">
          <SidebarToggle collapsed={sidebarCollapsed} onToggle={onToggleSidebar} />
          {title}
          {sidebarCollapsed && find && (
            <FindField find={find} className="ml-auto w-56 [-webkit-app-region:no-drag]" />
          )}
        </div>
        <div className="min-h-0 flex-1">{children}</div>
      </main>
    </div>
  )
}

function SidebarToggle({
  collapsed,
  onToggle
}: {
  collapsed: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Toggle sidebar"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="-ml-1.5 rounded-md p-1.5 text-muted-foreground outline-none [-webkit-app-region:no-drag] hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PanelLeft className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {collapsed ? 'Show sidebar' : 'Hide sidebar'} {'(⌘\\)'}
      </TooltipContent>
    </Tooltip>
  )
}

/** Cmd+\ toggles the sidebar, like in Finder and Notes. */
function useToggleShortcut(onToggle: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '\\' || !event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      onToggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onToggle])
}
