import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, Play, Search } from 'lucide-react'
import type { Run, RunRef } from '@shared/pipeline'
import { Button } from '@renderer/components/ui/button'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { useNavigate } from '@renderer/app/navigation'
import { PaneDivider } from '@renderer/components/shell/PaneDivider'
import { FirstRoutineEmptyState } from '@renderer/features/onboarding/FirstRoutineEmptyState'
import { RunList, RunPane, RunRowList, runKey, sameRun, type RunRow } from '@renderer/features/runs'
import { errorMessage } from '@renderer/lib/errors'
import { usePaneWidth, type PaneSize } from '@renderer/lib/usePaneWidth'
import { cn } from '@renderer/lib/utils'
import { needsMe } from './todayModel'
import type { TodayData } from './useTodayData'

const LIST_SIZE: PaneSize = {
  key: 'today-list',
  defaultWidth: 420,
  min: 320,
  max: 720,
  keep: 360,
  edge: 'right'
}

export interface TodayScreenProps {
  data: TodayData
  /** Already narrowed by "Find…". */
  rows: RunRow[]
  /** True while the "Find…" text narrows the list. */
  filtered: boolean
  /** Undefined: the overview of all routines. */
  routineId?: string
  selected?: { run: RunRef; stepId?: string }
  onSelect: (selected: { run: RunRef; stepId?: string } | undefined) => void
  onRunNow: (routineId: string, fresh: boolean) => void
  now?: () => Date
}

/** What needs me: a list of runs (overview or one routine) and the selected run next to it. */
export function TodayScreen({
  data,
  rows,
  filtered,
  routineId,
  selected,
  onSelect,
  onRunNow,
  now = () => new Date()
}: TodayScreenProps): React.JSX.Element {
  const navigate = useNavigate()
  const list = usePaneWidth(LIST_SIZE)

  if (data.loaded && data.routines.length === 0 && data.routineErrors.length === 0) {
    return (
      <FirstRoutineEmptyState
        onCreate={() => navigate({ id: 'builder', target: { kind: 'routine' } })}
      />
    )
  }

  const shown = routineId ? rows.filter((r) => r.run.ref.routineId === routineId) : rows
  const waiting = shown.filter(needsMe)
  const other = shown.filter((r) => !needsMe(r))
  const selectedKey = selected
    ? shown.find(
        (r) =>
          sameRun(r.run.ref, selected.run) && (!selected.stepId || r.stepId === selected.stepId)
      )?.key
    : undefined
  const select = (row: RunRow): void => onSelect({ run: row.run.ref, stepId: row.stepId })
  const at = now()
  const icons = new Map(data.routines.map((r) => [r.id, r.definition.icon]))

  return (
    <div className="flex h-full">
      <div
        {...(selected ? list.pane : {})}
        className={cn('overflow-y-auto', selected ? 'shrink-0' : 'min-w-0 flex-1')}
      >
        {routineId && (
          <RoutineHeader
            description={data.routines.find((r) => r.id === routineId)?.definition.description}
            onRunNow={(fresh) => onRunNow(routineId, fresh)}
          />
        )}
        {waiting.length > 0 && (
          <section aria-label="Waits for you" className="py-1">
            <RunRowList
              rows={waiting}
              selectedKey={selectedKey}
              onSelect={select}
              now={at}
              icons={icons}
            />
          </section>
        )}
        {other.length > 0 && (
          <section aria-label="Failed and running" className="border-t py-1">
            <RunRowList
              rows={other}
              selectedKey={selectedKey}
              onSelect={select}
              now={at}
              icons={icons}
            />
          </section>
        )}
        {data.loaded && shown.length === 0 && (
          <div className="flex flex-col items-center gap-1.5 p-10 text-center">
            {filtered ? (
              <>
                <Search className="size-5 text-muted-foreground" />
                <p className="text-base font-semibold">Nothing matches</p>
                <p className="text-sm text-muted-foreground">No open run has that text.</p>
              </>
            ) : (
              <>
                <CircleCheck className="size-5 text-success" />
                <p className="text-base font-semibold">All caught up</p>
                <p className="text-sm text-muted-foreground">Nothing needs you right now.</p>
              </>
            )}
          </div>
        )}
        {routineId && (
          <RecentRuns
            routineId={routineId}
            selected={selected?.run}
            onSelect={(run) => onSelect({ run: run.ref })}
            now={at}
          />
        )}
      </div>
      {selected && <PaneDivider divider={list.divider} label="Resize the run list" />}
      {selected && (
        <div className="min-w-0 flex-1">
          <RunPane
            key={runKey(selected.run)}
            runRef={selected.run}
            stepId={selected.stepId}
            onClose={() => onSelect(undefined)}
            now={now}
          />
        </div>
      )}
    </div>
  )
}

function RoutineHeader({
  description,
  onRunNow
}: {
  description?: string
  onRunNow: (fresh: boolean) => void
}): React.JSX.Element {
  const [fresh, setFresh] = useState(false)
  return (
    <div className="flex items-center gap-2 border-b px-4 py-2">
      <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{description}</p>
      <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Checkbox checked={fresh} onCheckedChange={(state) => setFresh(state === true)} />
        Get fresh data
      </label>
      <Button variant="outline" size="sm" onClick={() => onRunNow(fresh)}>
        <Play />
        Run now
      </Button>
    </div>
  )
}

const RECENT_LIMIT = 10

/** The routine's latest runs in any state, so I can look back at one. */
function RecentRuns({
  routineId,
  selected,
  onSelect,
  now
}: {
  routineId: string
  selected?: RunRef
  onSelect: (run: Run) => void
  now: Date
}): React.JSX.Element {
  const [runs, setRuns] = useState<Run[]>()
  const [error, setError] = useState<string>()

  const load = useCallback(
    (): Promise<void> =>
      window.daybreak.invoke('pipeline:list', { routineId, limit: RECENT_LIMIT }).then(
        (loaded) => {
          setRuns(loaded.entries)
          setError(undefined)
        },
        (e: unknown) => setError(errorMessage(e))
      ),
    [routineId]
  )

  useEffect(() => {
    const off = window.daybreak.on('pipeline:changed', () => void load())
    void load()
    return off
  }, [load])

  return (
    <section aria-label="Recent runs" className="border-t py-2">
      <h2 className="px-4 pb-1 text-xs font-medium text-muted-foreground">Recent runs</h2>
      {error && (
        <p role="alert" className="px-4 text-sm text-error">
          {error}
        </p>
      )}
      {runs?.length === 0 && <p className="px-4 text-sm text-muted-foreground">No runs yet.</p>}
      {runs && <RunList runs={runs} selected={selected} onSelect={onSelect} now={now} />}
    </section>
  )
}
