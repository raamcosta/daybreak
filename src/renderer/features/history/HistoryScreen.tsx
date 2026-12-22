import { useCallback, useEffect, useMemo, useState } from 'react'
import { History, Lightbulb } from 'lucide-react'
import type { Routine } from '@shared/model'
import type { Run, RunRef } from '@shared/pipeline'
import { useNavigate } from '@renderer/app/navigation'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { PaneDivider } from '@renderer/components/shell/PaneDivider'
import { Button } from '@renderer/components/ui/button'
import { NativeSelect } from '@renderer/components/ui/native-select'
import { RunList, RunPane, runKey } from '@renderer/features/runs'
import { errorMessage } from '@renderer/lib/errors'
import { matchesFind } from '@renderer/lib/find'
import { routineIcons } from '@renderer/lib/routineIcons'
import { usePaneWidth, type PaneSize } from '@renderer/lib/usePaneWidth'

export interface HistoryScreenProps {
  routines: Routine[]
  /** The sidebar's "Find…" text. */
  find: string
  selected?: RunRef
  onSelect: (ref: RunRef | undefined) => void
  /** The current time unless given. */
  now?: () => Date
}

const ALL = ''

interface RoutineRuns {
  routineId: string
  title: string
  /** Newest first. */
  runs: Run[]
}

/** Runs per routine, newest first, sorted by the routine's title. */
function groupByRoutine(runs: Run[]): RoutineRuns[] {
  const groups = new Map<string, RoutineRuns>()
  for (const run of runs) {
    const id = run.ref.routineId
    const group = groups.get(id) ?? { routineId: id, title: run.routineTitle, runs: [] }
    group.runs.push(run)
    groups.set(id, group)
  }
  for (const group of groups.values()) {
    group.runs.sort((a, b) => b.file.startedAt.localeCompare(a.file.startedAt))
  }
  return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title))
}

const DETAIL_SIZE: PaneSize = {
  key: 'history-detail',
  defaultWidth: 640,
  min: 400,
  max: 1000,
  keep: 320,
  edge: 'left'
}

/** Every run, per routine and newest first, with a read-only run pane. */
export function HistoryScreen({
  routines,
  find,
  selected,
  onSelect,
  now = () => new Date()
}: HistoryScreenProps): React.JSX.Element {
  const navigate = useNavigate()
  const [runs, setRuns] = useState<Run[]>()
  const [error, setError] = useState<string>()
  const [routineFilter, setRoutineFilter] = useState(ALL)
  const detail = usePaneWidth(DETAIL_SIZE)

  const load = useCallback(
    (): Promise<void> =>
      window.daybreak
        .invoke('pipeline:list', routineFilter === ALL ? {} : { routineId: routineFilter })
        .then(
          (loaded) => {
            setRuns(loaded.entries)
            setError(undefined)
          },
          (e: unknown) => setError(errorMessage(e))
        ),
    [routineFilter]
  )

  useEffect(() => {
    const off = window.daybreak.on('pipeline:changed', () => void load())
    void load()
    return off
  }, [load])

  const routineOptions = useMemo(
    () =>
      routines
        .map((r) => ({ id: r.id, title: r.definition.title }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [routines]
  )
  const groups = useMemo(
    () =>
      groupByRoutine(
        (runs ?? []).filter((run) => matchesFind(find, run.routineTitle, run.report?.summary))
      ),
    [runs, find]
  )
  const icons = useMemo(() => routineIcons(routines), [routines])
  const filtering = routineFilter !== ALL || find.trim() !== ''
  const at = now()

  return (
    <section aria-label="History" className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
          <NativeSelect
            aria-label="Routine"
            value={routineFilter}
            onChange={(e) => setRoutineFilter(e.target.value)}
            className="w-48"
          >
            <option value={ALL}>All routines</option>
            {routineOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </NativeSelect>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {runs && `${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">
          {error && (
            <p role="alert" className="p-4 text-sm text-error">
              {error}
            </p>
          )}
          {runs === undefined && !error && (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          )}
          {runs && groups.length === 0 && (
            <div className="flex flex-col items-center gap-1.5 p-10 text-center">
              <History className="size-5 text-muted-foreground" />
              <p className="text-base font-semibold">
                {filtering ? 'Nothing matches' : 'Nothing here yet'}
              </p>
              <p className="text-sm text-muted-foreground">
                {filtering
                  ? 'Try another routine or search.'
                  : 'Every run of every routine shows up here.'}
              </p>
            </div>
          )}
          {groups.map((group) => (
            <section key={group.routineId} aria-label={group.title}>
              <h2 className="sticky top-0 z-10 flex items-center gap-1.5 bg-background px-4 pt-3 pb-1 text-sm font-bold">
                <EntryIcon
                  kind="routine"
                  name={icons.get(group.routineId)}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 truncate">{group.title}</span>
              </h2>
              <RunList
                runs={group.runs}
                selected={selected}
                onSelect={(run) => onSelect(run.ref)}
                now={at}
              />
            </section>
          ))}
        </div>
      </div>
      {selected && <PaneDivider divider={detail.divider} label="Resize the run" />}
      {selected && (
        <div {...detail.pane} className="shrink-0">
          <RunPane
            key={runKey(selected)}
            runRef={selected}
            readOnly
            actions={
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  navigate({
                    id: 'builder',
                    target: {
                      kind: 'routine',
                      id: selected.routineId,
                      retro: { kind: 'run', run: selected }
                    }
                  })
                }
              >
                <Lightbulb />
                Retro this run
              </Button>
            }
            onClose={() => onSelect(undefined)}
            now={now}
          />
        </div>
      )}
    </section>
  )
}
