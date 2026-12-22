import { useEffect, useMemo, useState } from 'react'
import { Button } from '@renderer/components/ui/button'
import type {
  BuilderDefinitions,
  BuilderSubmitResult,
  RoutineEntry,
  SourceEntry
} from '@shared/builder'
import { RoutineFormView } from './RoutineFormView'
import {
  formFromDefinition,
  formProblems,
  newForm,
  toDefinition,
  type RoutineForm
} from './routineForm'
import { SourceFormView } from './SourceFormView'
import {
  newSourceForm,
  sourceFormFrom,
  sourceFormProblems,
  toSourceDefinition,
  type SourceForm
} from './sourceForm'
import { errorText } from './useBuilderSession'
import { useFileForm, type FileForm } from './useFileForm'

/**
 * A form in the builder. Once its file exists, the form writes my edits to it
 * as I type, so the chat sees them and its Save commits them. A reload of the
 * lists (e.g. a new source) never replaces my edits, but a change to the
 * form's own file does when I have none.
 */
export interface EditorProps {
  /** Edit this one; unset: make a new one. */
  id?: string
  definitions: BuilderDefinitions
  /** Hidden while the chat shows, but still mounted so the form keeps my edits. */
  visible: boolean
  /** The chat is answering, so a submit must wait. */
  chatBusy: boolean
  /** The open chat, where a second submit sends its work. */
  sessionId?: string
  /** Main wrote the file and either saved it or opened a chat. */
  onSubmitted: (id: string, result: BuilderSubmitResult) => void
  onError: (message: string) => void
}

/** Long enough that typing a word writes the file once, short enough to beat a switch to the chat. */
const DRAFT_DELAY_MS = 600

interface Submitter {
  busy: boolean
  status?: string
  problems: string[]
  /** Forgets the outcome of the last submit, after I change the form. */
  reset(): void
  submit(id: string, send: () => Promise<BuilderSubmitResult>): Promise<boolean>
}

/** Sends a form to main and keeps what came back: the status line or the problems. */
function useSubmitter(props: EditorProps): Submitter {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string>()
  const [problems, setProblems] = useState<string[]>([])
  return {
    busy,
    status,
    problems,
    reset() {
      setStatus(undefined)
      setProblems([])
    },
    async submit(id, send) {
      setBusy(true)
      setStatus(undefined)
      try {
        const result = await send()
        if (result.outcome === 'problems') {
          setProblems(result.problems)
          return false
        }
        if (result.outcome === 'saved') {
          setStatus(result.committed ? 'Saved' : 'Saved. Nothing had changed.')
        }
        props.onSubmitted(id, result)
        return true
      } catch (error) {
        props.onError(errorText(error))
        return false
      } finally {
        setBusy(false)
      }
    }
  }
}

export function RoutineEditor(props: EditorProps): React.JSX.Element | null {
  const { id, definitions } = props
  const [lookupId, setLookupId] = useState(id)
  const file = definitions.routines.entries.find((r) => r.id === (id ?? lookupId))
  const synced = useFileForm<RoutineForm, RoutineEntry>({
    file,
    initial: () => {
      if (!id) return newForm()
      // A routine that can't be read (e.g. the old format) starts empty, under its own id.
      return file
        ? formFromDefinition(file.id, file.definition)
        : { ...newForm(), isNew: false, id, idFollowsTitle: false }
    },
    fromFile: (entry) => formFromDefinition(entry.id, entry.definition),
    toDefinition,
    write: (form, expectedHash) =>
      window.daybreak.invoke('builder:writeDraft', {
        target: { kind: 'routine', id: form.id },
        definition: toDefinition(form),
        expectedHash,
        sessionId: props.sessionId
      }),
    canWrite: (form) => !form.isNew && formProblems(form).length === 0,
    paused: props.chatBusy,
    delayMs: DRAFT_DELAY_MS,
    onError: props.onError
  })
  const { form } = synced
  const submitter = useSubmitter(props)
  const problems = useMemo(
    () => [...staleProblem(synced, ROUTINE_FILE), ...formProblems(form), ...submitter.problems],
    [synced, form, submitter.problems]
  )
  const unreadable = id ? definitions.routines.errors.find((e) => e.id === id) : undefined

  const submit = async (askClaude: boolean): Promise<void> => {
    const accepted = await submitter.submit(form.id, () =>
      window.daybreak.invoke('builder:submit', {
        routineId: form.id,
        isNew: form.isNew,
        definition: toDefinition(form),
        askClaude,
        sessionId: props.sessionId
      })
    )
    if (accepted) {
      synced.markSaved({ ...form, isNew: false, idFollowsTitle: false })
      setLookupId(form.id)
    }
  }

  // The chat's Save commits what is on disk, so my edits must be there before it shows.
  const { flush } = synced
  useEffect(() => {
    if (!props.visible) flush()
  }, [props.visible, flush])

  if (!props.visible) return null
  return (
    <>
      <StaleBanner synced={synced} file={ROUTINE_FILE} />
      {unreadable && (
        <p role="alert" className="border-b bg-warning-tint px-4 py-2 text-sm">
          Its routine.md can&apos;t be read ({unreadable.error}). Fill in the form to write it
          again.
        </p>
      )}
      <RoutineFormView
        form={form}
        sources={definitions.sources.entries}
        problems={problems}
        busy={submitter.busy || props.chatBusy}
        status={submitter.status}
        onChange={(next) => {
          synced.setForm(next)
          submitter.reset()
        }}
        onSubmit={(askClaude) => void submit(askClaude)}
      />
    </>
  )
}

export function SourceEditor(props: EditorProps): React.JSX.Element | null {
  const { id, definitions } = props
  const [lookupId, setLookupId] = useState(id)
  const file = definitions.sources.entries.find((s) => s.id === (id ?? lookupId))
  const taken = useMemo(
    () =>
      new Set([
        ...definitions.sources.entries.map((s) => s.id),
        ...definitions.sources.errors.map((s) => s.id)
      ]),
    [definitions]
  )
  const synced = useFileForm<SourceForm, SourceEntry>({
    file,
    initial: () => {
      if (!id) return newSourceForm()
      return file
        ? sourceFormFrom(file.id, file.definition)
        : { ...newSourceForm(), isNew: false, id, idFollowsTitle: false }
    },
    fromFile: (entry) => sourceFormFrom(entry.id, entry.definition),
    toDefinition: toSourceDefinition,
    write: (form, expectedHash) =>
      window.daybreak.invoke('builder:writeDraft', {
        target: { kind: 'source', id: form.id },
        definition: toSourceDefinition(form),
        expectedHash,
        sessionId: props.sessionId
      }),
    canWrite: (form) => !form.isNew && sourceFormProblems(form, taken).length === 0,
    paused: props.chatBusy,
    delayMs: DRAFT_DELAY_MS,
    onError: props.onError
  })
  const { form } = synced
  const submitter = useSubmitter(props)
  const problems = useMemo(
    () => [
      ...staleProblem(synced, SOURCE_FILE),
      ...sourceFormProblems(form, taken),
      ...submitter.problems
    ],
    [synced, form, taken, submitter.problems]
  )
  const unreadable = id ? definitions.sources.errors.find((e) => e.id === id) : undefined

  const submit = async (askClaude: boolean): Promise<void> => {
    const accepted = await submitter.submit(form.id, () =>
      window.daybreak.invoke('builder:submitSource', {
        sourceId: form.id,
        isNew: form.isNew,
        definition: toSourceDefinition(form),
        askClaude,
        sessionId: props.sessionId
      })
    )
    if (accepted) {
      synced.markSaved({ ...form, isNew: false, idFollowsTitle: false })
      setLookupId(form.id)
    }
  }

  // The chat's Save commits what is on disk, so my edits must be there before it shows.
  const { flush } = synced
  useEffect(() => {
    if (!props.visible) flush()
  }, [props.visible, flush])

  if (!props.visible) return null
  return (
    <>
      <StaleBanner synced={synced} file={SOURCE_FILE} />
      {unreadable && (
        <p role="alert" className="border-b bg-warning-tint px-4 py-2 text-sm">
          Its source.md can&apos;t be read ({unreadable.error}). Fill in the form to write it again.
        </p>
      )}
      <SourceFormView
        form={form}
        problems={problems}
        busy={submitter.busy || props.chatBusy}
        status={submitter.status}
        onChange={(next) => {
          synced.setForm(next)
          submitter.reset()
        }}
        onSubmit={(askClaude) => void submit(askClaude)}
      />
    </>
  )
}

const ROUTINE_FILE = 'routine.md'
const SOURCE_FILE = 'source.md'

function staleProblem(synced: FileForm<unknown>, file: string): string[] {
  return synced.stale
    ? [`${file} changed on disk after you opened the form. Load it, or keep your edits.`]
    : []
}

function StaleBanner(props: { synced: FileForm<unknown>; file: string }): React.JSX.Element | null {
  if (!props.synced.stale) return null
  return (
    <div
      role="alert"
      className="flex items-center gap-2 border-b bg-warning-tint px-4 py-2 text-sm"
    >
      <p className="flex-1">
        {props.file} changed on disk, e.g. in the chat. A save now writes your edits over that
        change.
      </p>
      <Button size="sm" onClick={props.synced.loadFile}>
        Load the file
      </Button>
      <Button size="sm" variant="ghost" onClick={props.synced.keepEdits}>
        Keep my edits
      </Button>
    </div>
  )
}
