import { useCallback, useMemo, useRef, useState } from 'react'
import { MessageSquareText } from 'lucide-react'
import { toast } from 'sonner'
import type { RunRef } from '@shared/pipeline'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@renderer/components/ui/tooltip'
import { Toaster } from '@renderer/components/ui/sonner'
import { AppShell } from '@renderer/components/shell/AppShell'
import {
  NavigationContext,
  railScreenOf,
  type BuilderOpen,
  type Route
} from '@renderer/app/navigation'
import { useSidebarCollapsed } from '@renderer/app/useSidebarCollapsed'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { BoardScreen, BoardTitle } from '@renderer/features/board/BoardScreen'
import { BoardSidebar, BoardSidebarFooter } from '@renderer/features/board/BoardSidebar'
import { BuilderScreen, type BuilderState } from '@renderer/features/builder/BuilderScreen'
import { HistoryScreen } from '@renderer/features/history/HistoryScreen'
import { RoutinesScreen } from '@renderer/features/routines/RoutinesScreen'
import { useConfirmReplace } from '@renderer/features/routines/useConfirmReplace'
import { SettingsScreen } from '@renderer/features/settings/SettingsScreen'
import { SourcesScreen } from '@renderer/features/sources/SourcesScreen'
import { RunsStatusBar } from '@renderer/features/today/RunsStatusBar'
import { TodayScreen } from '@renderer/features/today/TodayScreen'
import { TodaySidebar } from '@renderer/features/today/TodaySidebar'
import { routineTitle, sidebarRoutines, todayRows } from '@renderer/features/today/todayModel'
import { useTodayData } from '@renderer/features/today/useTodayData'
import { errorMessage } from '@renderer/lib/errors'
import { useAppVersion } from '@renderer/lib/useAppVersion'
import { useNotificationEvents } from '@renderer/lib/useNotificationEvents'
import { useZoomVar } from '@renderer/lib/useZoomVar'
import { RoutineIconsContext, routineIcons } from '@renderer/lib/routineIcons'

export function App(): React.JSX.Element {
  const [route, setRoute] = useState<Route>({ id: 'board' })
  const [find, setFind] = useState('')
  // The builder chat lives only in its screen, so it stays mounted (hidden) until closed.
  const [builder, setBuilder] = useState<OpenBuilder>()
  // A builder route that would close an open chat, waiting for me to confirm.
  const [replacing, setReplacing] = useState<Route>()
  const builderKey = useRef(0)
  const data = useTodayData()
  const version = useAppVersion()
  useZoomVar()
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed(railScreenOf(route))

  const go = (next: Route): void => {
    if (railScreenOf(next) !== railScreenOf(route)) setFind('')
    if (next.id === 'builder' && !(builder && isOpen(builder, next.target))) {
      builderKey.current += 1
      setBuilder({
        target: next.target,
        key: builderKey.current,
        state: { id: next.target.id, chat: false }
      })
    }
    setRoute(next)
  }

  const navigate = (next: Route): void => {
    if (next.id === 'builder' && builder?.state.chat && !isOpen(builder, next.target)) {
      setReplacing(next)
      return
    }
    go(next)
  }

  const builderChanged = useCallback((state: BuilderState): void => {
    setBuilder((current) =>
      current && (current.state.id !== state.id || current.state.chat !== state.chat)
        ? { ...current, state }
        : current
    )
  }, [])

  useNotificationEvents(({ ref, stepId }) =>
    navigate({ id: 'today', routineId: ref.routineId, run: ref, stepId })
  )

  const titleOf = (id: string): string => routineTitle(data.routines, id)
  const allRows = useMemo(() => todayRows(data.runs, ''), [data.runs])
  const rows = useMemo(() => todayRows(data.runs, find), [data.runs, find])
  const sidebar = useMemo(
    () => sidebarRoutines(data.routines, allRows, data.routinesByLastRun),
    [data.routines, allRows, data.routinesByLastRun]
  )
  const icons = useMemo(() => routineIcons(data.routines), [data.routines])
  const waitingTotal = sidebar.reduce((sum, r) => sum + r.waiting, 0)

  const start = (routineId: string, fresh: boolean): void => {
    window.daybreak.invoke('pipeline:start', { routineId, fresh }).then(
      (run: RunRef) => setRoute({ id: 'today', routineId, run }),
      (error: unknown) =>
        toast.error(`Could not run ${titleOf(routineId)}`, { description: errorMessage(error) })
    )
  }

  const confirmReplace = useConfirmReplace(start)

  const today = route.id === 'today' ? route : undefined
  const selectToday = (routineId: string | undefined, run?: RunRef, stepId?: string): void =>
    setRoute({ id: 'today', routineId, run, stepId })
  const findable = route.id === 'today' || route.id === 'history'
  const backToBuilder =
    builder && route.id !== 'builder'
      ? `Back to the builder${builder.state.id ? ` (${builder.state.id})` : ''}`
      : undefined
  const openBuilder = (): void => {
    if (builder) navigate({ id: 'builder', target: builder.target })
  }

  return (
    <NavigationContext.Provider value={navigate}>
      <RoutineIconsContext.Provider value={icons}>
        <TooltipProvider delayDuration={400}>
          <AppShell
            rail={{
              selected: railScreenOf(route),
              onSelect: (id) => navigate({ id }),
              todayCount: waitingTotal
            }}
            title={
              route.id === 'board' ? (
                <BoardTitle />
              ) : (
                <h1 className="text-base font-bold">{screenTitle(route, titleOf)}</h1>
              )
            }
            find={findable ? { value: find, onChange: setFind } : undefined}
            sidebar={
              today ? (
                <TodaySidebar
                  routines={sidebar}
                  selectedRoutineId={today.routineId}
                  onSelect={(routineId) => selectToday(routineId)}
                />
              ) : route.id === 'board' ? (
                <BoardSidebar />
              ) : null
            }
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={toggleSidebar}
            sidebarFooter={
              <>
                {route.id === 'board' && <BoardSidebarFooter />}
                {backToBuilder && (
                  <button
                    type="button"
                    className="mx-2 mb-1 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md bg-info-tint px-2.5 py-1.5 text-left text-xs text-info hover:brightness-110"
                    onClick={() => openBuilder()}
                  >
                    <MessageSquareText className="size-3.5 shrink-0" />
                    <span className="truncate">{backToBuilder}</span>
                  </button>
                )}
                <RunsStatusBar runs={data.queue} />
                <p className="px-3 py-1.5 text-2xs text-muted-foreground">
                  {version ? `Version ${version}` : null}
                </p>
              </>
            }
            railFooter={
              <>
                {backToBuilder && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={backToBuilder}
                        onClick={() => openBuilder()}
                        className="flex size-8 items-center justify-center rounded-lg bg-info-tint text-info outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MessageSquareText className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">{backToBuilder}</TooltipContent>
                  </Tooltip>
                )}
                <RunsStatusBar runs={data.queue} compact />
              </>
            }
          >
            {today ? (
              <TodayScreen
                data={data}
                rows={rows}
                filtered={find.trim() !== ''}
                routineId={today.routineId}
                selected={today.run && { run: today.run, stepId: today.stepId }}
                onSelect={(selected) =>
                  selectToday(today.routineId, selected?.run, selected?.stepId)
                }
                onRunNow={confirmReplace.runNow}
              />
            ) : route.id === 'history' ? (
              <HistoryScreen
                routines={data.routines}
                find={find}
                selected={route.run}
                onSelect={(run) => setRoute({ id: 'history', run })}
              />
            ) : route.id === 'builder' ? null : (
              <OtherScreen route={route} />
            )}
            {builder && (
              <div hidden={route.id !== 'builder'} className="h-full">
                <BuilderScreen
                  key={builder.key}
                  target={builder.target}
                  onStateChange={builderChanged}
                  onDone={() => {
                    setBuilder(undefined)
                    go({ id: builder.target.kind === 'source' ? 'sources' : 'today' })
                  }}
                />
              </div>
            )}
          </AppShell>
          <ConfirmDialog
            open={replacing !== undefined}
            title="Close the open builder chat?"
            description={`The builder chat for ${builder ? builderName(builder) : 'another routine'} is still open. If you go on, it closes and you lose the conversation. Files it already wrote stay as they are.`}
            confirm="Close it and go on"
            cancel="Keep that chat"
            onConfirm={() => {
              const next = replacing
              setReplacing(undefined)
              if (next) go(next)
            }}
            onCancel={() => setReplacing(undefined)}
          />
          {confirmReplace.dialog}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </RoutineIconsContext.Provider>
    </NavigationContext.Provider>
  )
}

interface OpenBuilder {
  /** What the builder was opened for. */
  target: BuilderOpen
  /** Remounts the builder when it opens for something else. */
  key: number
  state: BuilderState
}

/**
 * The builder is already open for this, also when it was new and has an id
 * now. A new retro always opens its own chat; "Back to the builder" sends the
 * open builder's own target.
 */
function isOpen(builder: OpenBuilder, target: BuilderOpen): boolean {
  if (target.retro) return target === builder.target
  return (
    builder.target.kind === target.kind &&
    (builder.target.id === target.id || builder.state.id === target.id)
  )
}

function builderName({ target, state }: OpenBuilder): string {
  const id = state.id ?? target.id
  return id ? `the ${target.kind} ${id}` : `a new ${target.kind}`
}

function OtherScreen({ route }: { route: Route }): React.JSX.Element | null {
  switch (route.id) {
    case 'today':
    case 'history':
    case 'builder':
      return null
    case 'board':
      return <BoardScreen />
    case 'routines':
      return <RoutinesScreen />
    case 'sources':
      return <SourcesScreen />
    case 'settings':
      return <SettingsScreen />
  }
}

function screenTitle(route: Route, titleOf: (routineId: string) => string): string {
  switch (route.id) {
    case 'today':
      return route.routineId ? titleOf(route.routineId) : 'Today'
    case 'board':
      return 'Board'
    case 'history':
      return 'History'
    case 'routines':
      return 'Routines'
    case 'sources':
      return 'Sources'
    case 'settings':
      return 'Settings'
    case 'builder':
      return 'Builder'
  }
}
