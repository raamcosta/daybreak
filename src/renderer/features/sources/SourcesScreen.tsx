import { useCallback, useEffect, useMemo, useState } from 'react'
import { Database, FolderOpen, LoaderCircle, Pencil, Play } from 'lucide-react'
import { toast } from 'sonner'
import type { RoutineEntry, SourceEntry } from '@shared/builder'
import type { LoadError, SourceDataFile } from '@shared/model'
import { flatSteps, type SourceDefinition } from '@shared/pipeline'
import { useNavigate } from '@renderer/app/navigation'
import {
  CardGrid,
  DetailPanel,
  DetailView,
  EmptyState,
  EntryCard,
  ErrorCard,
  OverviewToolbar
} from '@renderer/components/overview/Overview'
import { useOpenEntry } from '@renderer/components/overview/useOpenEntry'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { MarkdownPreview } from '@renderer/features/blocks'
import { errorMessage } from '@renderer/lib/errors'
import { openTarget } from '@renderer/lib/openTarget'
import { useDefinitions } from '@renderer/lib/useDefinitions'

interface Loaded {
  sources: SourceEntry[]
  errors: LoadError[]
  routines: RoutineEntry[]
}

const KIND_NAMES: Record<SourceDefinition['kind'], string> = {
  prompt: 'AI prompt',
  script: 'run.sh script'
}

/** A grid of every source; a click shows one with its newest output, "Run now" and "Edit". */
export function SourcesScreen(): React.JSX.Element {
  const navigate = useNavigate()
  const { definitions, error } = useDefinitions()
  const { openId, open, close, cardRef } = useOpenEntry()

  const data = useMemo((): Loaded | undefined => {
    if (!definitions) return undefined
    const { sources, routines } = definitions
    return {
      sources: [...sources.entries].sort((a, b) =>
        a.definition.title.localeCompare(b.definition.title)
      ),
      errors: sources.errors,
      routines: routines.entries
    }
  }, [definitions])

  const newSource = (): void => navigate({ id: 'builder', target: { kind: 'source' } })
  const opened = data?.sources.find((s) => s.id === openId)
  const count = data?.sources.length ?? 0
  const empty = data !== undefined && count === 0 && data.errors.length === 0
  const usedBy = (sourceId: string): RoutineEntry[] =>
    data?.routines.filter((r) => readsSource(r, sourceId)) ?? []

  return (
    <section aria-label="Sources" className="flex h-full flex-col">
      {opened ? (
        <SourceDetail key={opened.id} source={opened} usedBy={usedBy(opened.id)} onBack={close} />
      ) : (
        <>
          <OverviewToolbar
            count={data && `${count} ${count === 1 ? 'source' : 'sources'}`}
            newLabel="New source"
            onNew={newSource}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {error && (
              <p role="alert" className="text-sm text-error">
                {error}
              </p>
            )}
            {!data && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
            {empty && (
              <EmptyState
                icon={Database}
                title="No sources yet"
                text="A source collects data, like your GitHub activity, for your routines to read."
                action="Create your first source"
                onAction={newSource}
              />
            )}
            {data && !empty && (
              <CardGrid label="Source list">
                {data.sources.map((source) => {
                  const users = usedBy(source.id).length
                  return (
                    <EntryCard
                      key={source.id}
                      icon={{ kind: 'source', name: source.definition.icon }}
                      title={source.definition.title}
                      description={source.definition.description}
                      facts={[
                        `${KIND_NAMES[source.definition.kind]} · ${collectsName(source.definition)}`,
                        users === 0 ? (
                          <span className="text-muted-foreground">Not used by a routine</span>
                        ) : (
                          `Used by ${users} ${users === 1 ? 'routine' : 'routines'}`
                        )
                      ]}
                      onOpen={() => open(source.id)}
                      cardRef={cardRef(source.id)}
                    />
                  )
                })}
                {data.errors.map((loadError) => (
                  <ErrorCard
                    key={loadError.id}
                    id={loadError.id}
                    error={loadError.error}
                    onEdit={() =>
                      navigate({ id: 'builder', target: { kind: 'source', id: loadError.id } })
                    }
                  />
                ))}
              </CardGrid>
            )}
          </div>
        </>
      )}
    </section>
  )
}

function collectsName(definition: SourceDefinition): string {
  return definition.reuse === 'period' ? 'One day' : 'What is true now'
}

function readsSource(routine: RoutineEntry, sourceId: string): boolean {
  return flatSteps(routine.definition.steps).some(
    (step) => step.type === 'source' && step.sources.includes(sourceId)
  )
}

function SourceDetail({
  source,
  usedBy,
  onBack
}: {
  source: SourceEntry
  usedBy: RoutineEntry[]
  onBack: () => void
}): React.JSX.Element {
  const navigate = useNavigate()
  const [latest, setLatest] = useState<SourceDataFile | null>()
  const [running, setRunning] = useState(false)
  const { definition } = source

  const loadLatest = useCallback(
    (): Promise<void> =>
      window.daybreak.invoke('sources:latestData', source.id).then(setLatest, (e: unknown) => {
        setLatest(null)
        toast.error('Could not read the latest output', { description: errorMessage(e) })
      }),
    [source.id]
  )

  useEffect(() => {
    void loadLatest()
  }, [loadLatest])

  const runNow = async (): Promise<void> => {
    setRunning(true)
    try {
      const { period } = await window.daybreak.invoke('sources:runNow', source.id)
      toast.success(`${definition.title} ran`, { description: period })
      await loadLatest()
    } catch (e) {
      toast.error(`${definition.title} failed`, { description: errorMessage(e) })
    } finally {
      setRunning(false)
    }
  }

  return (
    <DetailView
      icon={{ kind: 'source', name: definition.icon }}
      title={definition.title}
      backLabel="Back to sources"
      onBack={onBack}
      badges={
        <>
          <Badge variant="info">{collectsName(definition)}</Badge>
          {definition.kind === 'script' && <Badge variant="info">run.sh</Badge>}
        </>
      }
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate({ id: 'builder', target: { kind: 'source', id: source.id } })}
          >
            <Pencil />
            Edit
          </Button>
          <Button variant="outline" size="sm" disabled={running} onClick={() => void runNow()}>
            {running ? <LoaderCircle className="animate-spin" /> : <Play />}
            {running ? 'Running…' : 'Run now'}
          </Button>
        </>
      }
    >
      <p className="text-sm">{definition.description}</p>
      {definition.ask && <p className="text-sm text-muted-foreground">Ask: {definition.ask}</p>}
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Kind</dt>
        <dd>{KIND_NAMES[definition.kind]}</dd>
        <dt className="text-muted-foreground">Collects</dt>
        <dd>
          {definition.reuse === 'period'
            ? 'One day at a time. Each day is saved, and every routine reuses it.'
            : 'What is true now, on every routine run.'}
        </dd>
        <dt className="text-muted-foreground">Model</dt>
        <dd>{definition.model ?? <span className="text-muted-foreground">Default</span>}</dd>
        <dt className="text-muted-foreground">Tools</dt>
        <dd className="flex flex-wrap gap-1">
          {definition.tools.length === 0 && <span className="text-muted-foreground">None</span>}
          {definition.tools.map((tool) => (
            <code
              key={tool}
              className="rounded-sm bg-warning-tint px-1 font-mono text-xs leading-5 text-warning"
            >
              {tool}
            </code>
          ))}
        </dd>
        <dt className="text-muted-foreground">Used by</dt>
        <dd className="flex flex-wrap gap-1">
          {usedBy.length === 0 && <span className="text-muted-foreground">No routine</span>}
          {usedBy.map((routine) => (
            <Button
              key={routine.id}
              variant="outline"
              size="xs"
              aria-label={`Edit ${routine.definition.title}`}
              onClick={() =>
                navigate({ id: 'builder', target: { kind: 'routine', id: routine.id } })
              }
            >
              <Pencil />
              {routine.definition.title}
            </Button>
          ))}
        </dd>
      </dl>
      <DetailPanel
        title="Latest output"
        extra={
          latest && (
            <>
              <span className="text-xs text-muted-foreground">{latest.period}</span>
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto"
                onClick={() => openTarget({ kind: 'file', path: latest.path })}
              >
                <FolderOpen />
                Open file
              </Button>
            </>
          )
        }
      >
        {latest === undefined && <p className="text-sm text-muted-foreground">Loading…</p>}
        {latest === null && (
          <p className="text-sm text-muted-foreground">No output yet. Run it to see some.</p>
        )}
        {latest && <MarkdownPreview text={latest.content} onOpen={openTarget} />}
      </DetailPanel>
    </DetailView>
  )
}
