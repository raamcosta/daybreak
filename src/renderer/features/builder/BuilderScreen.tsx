import { useCallback, useEffect, useRef, useState } from 'react'
import { MessageSquareText, Save, SquareTerminal, Undo2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { BuilderSubmitResult } from '@shared/builder'
import type { BuilderOpen } from '@renderer/app/navigation'
import { ConfirmDialog } from '@renderer/components/ConfirmDialog'
import { EntryIcon } from '@renderer/components/EntryIcon'
import { Button } from '@renderer/components/ui/button'
import { useDefinitions } from '@renderer/lib/useDefinitions'
import { cn } from '@renderer/lib/utils'
import { ChatMessageView } from './ChatMessageView'
import { Composer } from './Composer'
import { RoutineEditor, SourceEditor } from './editors'
import { errorText, useBuilderSession, type ChatSession } from './useBuilderSession'

export interface BuilderState {
  /** Set once the form wrote the routine or source, or when it edits one. */
  id?: string
  /** A builder chat is open, so replacing this builder loses it. */
  chat: boolean
}

export interface BuilderScreenProps {
  /** What to edit. Remount (with a `key`) to start again. */
  target: BuilderOpen
  onDone: () => void
  onStateChange?: (state: BuilderState) => void
}

const SUBTITLES: Record<BuilderOpen['kind'], string> = {
  routine: 'Fill in the routine and its steps. The AI writes the prompts and scripts.',
  source: 'Fill in the source. The AI writes its prompt or run.sh.'
}

/**
 * The builder: a form for a routine or a source first. Save writes its file,
 * and when there is something to build (a new step or source, a changed Ask,
 * a missing file), main opens a chat with Claude to write it.
 */
export function BuilderScreen({
  target,
  onDone,
  onStateChange
}: BuilderScreenProps): React.JSX.Element {
  const onError = useCallback((message: string) => toast.error(message), [])
  const { definitions, error: loadError, reload } = useDefinitions()
  const [session, setSession] = useState<ChatSession>()
  const [view, setView] = useState<'form' | 'chat'>(target.retro ? 'chat' : 'form')
  const [savedId, setSavedId] = useState(target.id)
  // Bumped to read the form again from the files, e.g. after a discard.
  const [formKey, setFormKey] = useState(0)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const builder = useBuilderSession(session, onError)
  const { chat } = builder

  useEffect(() => {
    onStateChange?.({ id: savedId, chat: session !== undefined })
  }, [onStateChange, savedId, session])

  // Started once: a second start would open a second chat.
  const retroStarted = useRef(false)
  useEffect(() => {
    const { id, retro } = target
    if (!id || !retro || retroStarted.current) return
    retroStarted.current = true
    window.daybreak.invoke('builder:startRetro', { routineId: id, scope: retro }).then(
      (result) => {
        setSession({ sessionId: result.sessionId, cwd: result.cwd })
        setView('chat')
      },
      (error: unknown) => {
        setView('form')
        onError(`Could not start the retro: ${errorText(error)}`)
      }
    )
  }, [target, onError])

  // A turn left running after this builder is replaced would still write files.
  const stopTurn = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    stopTurn.current = chat.busy ? () => void builder.cancel() : undefined
  })
  useEffect(() => () => stopTurn.current?.(), [])

  const submitted = (id: string, result: BuilderSubmitResult): void => {
    setSavedId(id)
    if (result.outcome === 'chat') {
      setSession({ sessionId: result.sessionId, cwd: result.cwd })
      setView('chat')
    }
  }

  const unsaved = savedId
    ? definitions?.unsaved.find((c) => c.kind === target.kind && c.id === savedId)
    : undefined
  const neverSaved = unsaved?.state === 'new'

  const discard = async (): Promise<void> => {
    setConfirmDiscard(false)
    if (!savedId) return
    try {
      const { outcome } = await window.daybreak.invoke('builder:discard', {
        target: { kind: target.kind, id: savedId },
        sessionId: session?.sessionId
      })
      if (outcome === 'deleted') {
        toast.success(`Deleted the draft ${savedId}`)
        onDone()
        return
      }
      setSession(undefined)
      setView('form')
      await reload()
      setFormKey((key) => key + 1)
      toast.success('Discarded your changes')
    } catch (error) {
      onError(errorText(error))
    }
  }

  const done = (): void => {
    if (chat.busy) void builder.cancel()
    onDone()
  }

  const heading = target.retro
    ? `Retro of ${savedId}`
    : savedId
      ? `Edit ${savedId}`
      : `New ${target.kind}`
  const Editor = target.kind === 'routine' ? RoutineEditor : SourceEditor
  const entries =
    target.kind === 'routine' ? definitions?.routines.entries : definitions?.sources.entries
  const savedIcon = entries?.find((entry) => entry.id === savedId)?.definition.icon

  return (
    <section aria-label="Builder" className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-1.5 text-base font-bold">
            <EntryIcon
              kind={target.kind}
              name={savedIcon}
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="truncate">{heading}</span>
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            {view === 'form'
              ? SUBTITLES[target.kind]
              : chat.problems.length > 0
                ? `${chat.problems.length} problem(s) to fix before saving`
                : chat.changes.length > 0
                  ? 'Unsaved changes'
                  : 'The AI builds what the form needs, asks questions and proposes improvements.'}
          </p>
        </div>
        {session && (
          <div className="flex rounded-md border p-0.5" role="group" aria-label="View">
            {(['form', 'chat'] as const).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={view === name}
                onClick={() => {
                  setView(name)
                  // The watcher can miss a change, and the form must not show old values.
                  if (name === 'form') void reload()
                }}
                className={cn(
                  'rounded-sm px-2 py-0.5 text-xs font-medium',
                  view === name ? 'bg-selected' : 'text-muted-foreground hover:bg-hover'
                )}
              >
                {name === 'form' ? 'Form' : 'Chat'}
              </button>
            ))}
          </div>
        )}
        {unsaved && (
          <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(true)}>
            <Undo2 />
            Discard changes
          </Button>
        )}
        {view === 'chat' && session && (
          <>
            <Button variant="ghost" size="sm" onClick={() => void builder.openInTerminal()}>
              <SquareTerminal />
              Open in terminal
            </Button>
            <Button
              size="sm"
              disabled={chat.busy || chat.problems.length > 0}
              onClick={() => void builder.save()}
            >
              <Save />
              Save
            </Button>
          </>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Close the builder" onClick={done}>
          <X />
        </Button>
      </header>

      {loadError && (
        <p role="alert" className="px-4 py-2 text-sm text-error">
          Could not read the routines and sources: {loadError}
        </p>
      )}
      {!definitions && !loadError && (
        <p className="px-4 py-2 text-sm text-muted-foreground">Loading…</p>
      )}
      {definitions && (
        <Editor
          key={formKey}
          id={savedId}
          definitions={definitions}
          visible={view === 'form'}
          chatBusy={chat.busy}
          sessionId={session?.sessionId}
          onSubmitted={submitted}
          onError={onError}
        />
      )}
      {session && <ChatView hidden={view !== 'chat'} builder={builder} />}
      {!session && view === 'chat' && (
        <p className="flex items-center gap-1.5 px-4 py-2 text-sm text-muted-foreground">
          <MessageSquareText className="size-3.5" />
          Starting the retro…
        </p>
      )}
      <ConfirmDialog
        open={confirmDiscard}
        title={neverSaved ? 'Delete this draft?' : 'Discard your changes?'}
        description={
          neverSaved
            ? `The ${target.kind} ${savedId} was never saved. This deletes its folder and every file in it, and closes the chat.`
            : `This puts the files of the ${target.kind} ${savedId} back as they were when you last saved, and closes the chat. You lose every change since then.`
        }
        confirm={neverSaved ? 'Delete the draft' : 'Discard changes'}
        cancel="Keep them"
        onConfirm={() => void discard()}
        onCancel={() => setConfirmDiscard(false)}
      />
    </section>
  )
}

function ChatView({
  hidden,
  builder
}: {
  hidden: boolean
  builder: ReturnType<typeof useBuilderSession>
}): React.JSX.Element {
  const { chat } = builder
  const bottom = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' })
  }, [chat.messages])

  return (
    <div hidden={hidden} className="flex min-h-0 flex-1 flex-col">
      <div role="log" aria-label="Builder chat" className="min-h-0 flex-1 overflow-y-auto py-2">
        {chat.messages.length === 0 && (
          <p className="flex items-center gap-1.5 px-4 py-2 text-sm text-muted-foreground">
            <MessageSquareText className="size-3.5" />
            Starting the chat…
          </p>
        )}
        {chat.messages.map((message) => (
          <ChatMessageView key={message.id} message={message} />
        ))}
        <div ref={bottom} />
      </div>
      <div className="shrink-0 px-4 pb-4">
        <Composer
          busy={chat.busy}
          onSend={(text) => void builder.send(text)}
          onStop={() => void builder.cancel()}
        />
      </div>
    </div>
  )
}
