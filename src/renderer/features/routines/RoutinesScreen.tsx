import { useCallback, useEffect, useState } from 'react'
import { Lightbulb, Pause, Pencil, Play } from 'lucide-react'
import { toast } from 'sonner'
import type { RoutineEntry, SourceEntry } from '@shared/builder'
import type { LoadError } from '@shared/model'
import type { RoutineSchedule, SchedulerStatus } from '@shared/scheduler'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  CardGrid,
  DetailPanel,
  DetailView,
  EntryCard,
  ErrorCard,
  OverviewToolbar
} from '@renderer/components/overview/Overview'
import { useOpenEntry } from '@renderer/components/overview/useOpenEntry'
import { useNavigate } from '@renderer/app/navigation'
import { ReadOnlyStepGraph } from '@renderer/features/builder/StepGraph'
import { FirstRoutineEmptyState } from '@renderer/features/onboarding/FirstRoutineEmptyState'
import { errorMessage } from '@renderer/lib/errors'
import { RetroDialog } from './RetroDialog'
import { useConfirmReplace } from './useConfirmReplace'
import { scheduleText, whenText } from './scheduleText'

interface Loaded {
  routines: RoutineEntry[]
  errors: LoadError[]
  sources: SourceEntry[]
  schedule: SchedulerStatus
}

const RETRO_NAMES: Record<RoutineEntry['definition']['retro'], string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  off: 'Off'
}

/** A grid of every routine; a click shows one with its steps and buttons to run, pause and edit it. */
export function RoutinesScreen({
  now = () => new Date()
}: {
  /** For "Today" and "Tomorrow"; the current time unless given. */
  now?: () => Date
}): React.JSX.Element {
  const navigate = useNavigate()
  const [data, setData] = useState<Loaded>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [retroFor, setRetroFor] = useState<RoutineEntry>()
  const { openId, open, close, cardRef } = useOpenEntry()

  const load = useCallback(
    (): Promise<void> =>
      Promise.all([
        window.daybreak.invoke('builder:definitions'),
        window.daybreak.invoke('scheduler:status')
      ]).then(
        ([definitions, schedule]) => {
          setData({
            routines: [...definitions.routines.entries].sort((a, b) =>
              a.definition.title.localeCompare(b.definition.title)
            ),
            errors: definitions.routines.errors,
            sources: definitions.sources.entries,
            schedule
          })
          setError(undefined)
        },
        (e: unknown) => setError(errorMessage(e))
      ),
    []
  )

  useEffect(() => {
    const offRuns = window.daybreak.on('pipeline:changed', () => void load())
    const offFiles = window.daybreak.on('builder:definitionsChanged', () => void load())
    void load()
    return () => {
      offRuns()
      offFiles()
    }
  }, [load])

  const start = (routine: RoutineEntry): void => {
    window.daybreak.invoke('pipeline:start', { routineId: routine.id }).then(
      (ref) =>
        toast.success(`${routine.definition.title} is running`, {
          action: {
            label: 'Open',
            onClick: () => navigate({ id: 'today', routineId: ref.routineId, run: ref })
          }
        }),
      (e: unknown) =>
        toast.error(`Could not run ${routine.definition.title}`, { description: errorMessage(e) })
    )
  }

  const confirmReplace = useConfirmReplace((routineId) => {
    const routine = data?.routines.find((r) => r.id === routineId)
    if (routine) start(routine)
  })

  const setPaused = async (routine: RoutineEntry, paused: boolean): Promise<void> => {
    setBusy(routine.id)
    try {
      await window.daybreak.invoke('routines:setPaused', { routineId: routine.id, paused })
      await load()
    } catch (e) {
      toast.error(`Could not ${paused ? 'pause' : 'resume'} ${routine.definition.title}`, {
        description: errorMessage(e)
      })
    } finally {
      setBusy(undefined)
    }
  }

  const newRoutine = (): void => navigate({ id: 'builder', target: { kind: 'routine' } })
  const opened = data?.routines.find((r) => r.id === openId)
  const count = data?.routines.length ?? 0
  const empty = data !== undefined && count === 0 && data.errors.length === 0

  return (
    <section aria-label="Routines" className="flex h-full flex-col">
      {opened && data ? (
        <RoutineDetail
          routine={opened}
          schedule={data.schedule.routines[opened.id]}
          sources={data.sources}
          busy={busy === opened.id}
          now={now}
          onBack={close}
          onRunNow={() => confirmReplace.runNow(opened.id)}
          onSetPaused={(paused) => void setPaused(opened, paused)}
          onEdit={() => navigate({ id: 'builder', target: { kind: 'routine', id: opened.id } })}
          onRetro={() => setRetroFor(opened)}
        />
      ) : (
        <>
          <OverviewToolbar
            count={data && `${count} ${count === 1 ? 'routine' : 'routines'}`}
            newLabel="New routine"
            onNew={newRoutine}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {error && (
              <p role="alert" className="text-sm text-error">
                {error}
              </p>
            )}
            {!data && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
            {empty && <FirstRoutineEmptyState onCreate={newRoutine} />}
            {data && !empty && (
              <CardGrid label="Routine list">
                {data.routines.map((routine) => {
                  const schedule = data.schedule.routines[routine.id]
                  return (
                    <EntryCard
                      key={routine.id}
                      icon={{ kind: 'routine', name: routine.definition.icon }}
                      title={routine.definition.title}
                      badges={<StateBadges routine={routine} schedule={schedule} />}
                      description={routine.definition.description}
                      facts={[
                        scheduleText(routine.definition),
                        schedule?.lastPeriod ? (
                          `Last run ${schedule.lastPeriod}`
                        ) : (
                          <span className="text-muted-foreground">Never run</span>
                        )
                      ]}
                      onOpen={() => open(routine.id)}
                      cardRef={cardRef(routine.id)}
                    />
                  )
                })}
                {data.errors.map((loadError) => (
                  <ErrorCard
                    key={loadError.id}
                    id={loadError.id}
                    error={loadError.error}
                    onEdit={() =>
                      navigate({ id: 'builder', target: { kind: 'routine', id: loadError.id } })
                    }
                  />
                ))}
              </CardGrid>
            )}
          </div>
        </>
      )}
      {confirmReplace.dialog}
      {retroFor && (
        <RetroDialog
          key={retroFor.id}
          routine={{ id: retroFor.id, title: retroFor.definition.title }}
          now={now}
          onCancel={() => setRetroFor(undefined)}
          onStart={(scope) => {
            setRetroFor(undefined)
            navigate({
              id: 'builder',
              target: { kind: 'routine', id: retroFor.id, retro: scope }
            })
          }}
        />
      )}
    </section>
  )
}

function StateBadges({
  routine,
  schedule
}: {
  routine: RoutineEntry
  schedule?: RoutineSchedule
}): React.JSX.Element | null {
  const { paused } = routine.definition
  if (!paused && !schedule?.draft && !schedule?.editing) return null
  return (
    <>
      {paused && <Badge variant="warning">Paused</Badge>}
      {schedule?.draft && <Badge variant="secondary">Draft</Badge>}
      {schedule?.editing && <Badge variant="warning">Being edited</Badge>}
    </>
  )
}

function RoutineDetail({
  routine,
  schedule,
  sources,
  busy,
  now,
  onBack,
  onRunNow,
  onSetPaused,
  onEdit,
  onRetro
}: {
  routine: RoutineEntry
  schedule?: RoutineSchedule
  sources: SourceEntry[]
  busy: boolean
  now: () => Date
  onBack: () => void
  onRunNow: () => void
  onSetPaused: (paused: boolean) => void
  onEdit: () => void
  onRetro: () => void
}): React.JSX.Element {
  const { definition } = routine
  const coveredUntil = useCoveredUntil(routine)
  return (
    <DetailView
      icon={{ kind: 'routine', name: definition.icon }}
      title={definition.title}
      backLabel="Back to routines"
      badges={<StateBadges routine={routine} schedule={schedule} />}
      onBack={onBack}
      actions={
        <>
          <Button variant="outline" size="sm" onClick={onRunNow}>
            <Play />
            Run now
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onSetPaused(!definition.paused)}
          >
            {definition.paused ? <Play /> : <Pause />}
            {definition.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button variant="outline" size="sm" onClick={onEdit}>
            <Pencil />
            Edit
          </Button>
          <Button variant="outline" size="sm" onClick={onRetro}>
            <Lightbulb />
            Retro…
          </Button>
        </>
      }
    >
      {definition.description && <p className="text-sm">{definition.description}</p>}
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Schedule</dt>
        <dd>{scheduleText(definition)}</dd>
        <dt className="text-muted-foreground">Retro</dt>
        <dd>{RETRO_NAMES[definition.retro]}</dd>
        <dt className="text-muted-foreground">Last run</dt>
        <dd>{schedule?.lastPeriod ?? <span className="text-muted-foreground">Never</span>}</dd>
        <dt className="text-muted-foreground">Next run</dt>
        <dd>
          <NextRun routine={routine} schedule={schedule} now={now} />
        </dd>
        <dt className="text-muted-foreground">Covers</dt>
        <dd>
          {definition.covers === 'sinceApproved'
            ? 'Every day since the last approved run'
            : 'The day before each run'}
          {definition.skipWeekends && ', without weekends'}
          {coveredUntil && (
            <span className="text-muted-foreground"> · covered up to {coveredUntil}</span>
          )}
        </dd>
      </dl>
      <DetailPanel title="Steps">
        <div className="max-w-md py-1">
          <ReadOnlyStepGraph routineId={routine.id} definition={definition} sources={sources} />
        </div>
      </DetailPanel>
    </DetailView>
  )
}

function NextRun({
  routine,
  schedule,
  now
}: {
  routine: RoutineEntry
  schedule?: RoutineSchedule
  now: () => Date
}): React.JSX.Element {
  if (schedule?.held) {
    return (
      <span className="text-warning">Waiting: save or discard your changes in the builder</span>
    )
  }
  if (schedule?.nextRunAt) {
    return <time dateTime={schedule.nextRunAt}>{whenText(schedule.nextRunAt, now())}</time>
  }
  return (
    <span className="text-muted-foreground">
      {schedule?.draft
        ? 'Draft: save it in the builder'
        : routine.definition.paused
          ? 'Paused'
          : 'Not scheduled'}
    </span>
  )
}

/** The last day an approved run covered, for routines that cover every day since then. */
function useCoveredUntil(routine: RoutineEntry): string | undefined {
  const [day, setDay] = useState<string>()
  const since = routine.definition.covers === 'sinceApproved'
  useEffect(() => {
    if (!since) return undefined
    let live = true
    const load = (): void => {
      window.daybreak.invoke('pipeline:coveredUntil', routine.id).then(
        (value) => live && setDay(value ?? undefined),
        () => undefined
      )
    }
    load()
    const off = window.daybreak.on('pipeline:changed', load)
    return () => {
      live = false
      off()
    }
  }, [routine.id, since])
  return since ? day : undefined
}
