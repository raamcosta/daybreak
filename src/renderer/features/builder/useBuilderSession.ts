import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BuilderEvent } from '@shared/builder'
import { emptyChat, reduceChat, type ChatState } from './chatState'

export interface ChatSession {
  sessionId: string
  /** The routines folder, where the chat runs. "Open in terminal" resumes from here. */
  cwd: string
}

export interface BuilderSession {
  chat: ChatState
  send(text: string): Promise<void>
  save(): Promise<void>
  cancel(): Promise<void>
  openInTerminal(): Promise<void>
}

/**
 * Follows the events of the builder chat that the form opened. Events can
 * arrive before `builder:submit` answers, so they are kept for every session
 * from the moment the screen mounts.
 */
export function useBuilderSession(
  session: ChatSession | undefined,
  onError: (message: string) => void
): BuilderSession {
  const [events, setEvents] = useState<Record<string, BuilderEvent[]>>({})

  useEffect(
    () =>
      window.daybreak.on('builder:event', ({ sessionId, event }) => {
        setEvents((all) => ({ ...all, [sessionId]: [...(all[sessionId] ?? []), event] }))
      }),
    []
  )

  const sessionId = session?.sessionId
  const chat = useMemo(
    () => (sessionId ? (events[sessionId] ?? []).reduce(reduceChat, emptyChat) : emptyChat),
    [events, sessionId]
  )

  const call = useCallback(
    async (action: (id: string) => Promise<unknown>): Promise<void> => {
      if (!sessionId) return
      try {
        await action(sessionId)
      } catch (error) {
        onError(errorText(error))
      }
    },
    [sessionId, onError]
  )

  return {
    chat,
    send: (text) => call((id) => window.daybreak.invoke('builder:send', { sessionId: id, text })),
    save: () => call((id) => window.daybreak.invoke('builder:save', id)),
    cancel: () => call((id) => window.daybreak.invoke('builder:cancel', id)),
    openInTerminal: () =>
      call(() =>
        window.daybreak.invoke('terminal:open', {
          kind: 'builder',
          cwd: session?.cwd ?? '',
          sessionId: chat.claudeSessionId
        })
      )
  }
}

/** Electron prefixes rejected IPC calls with "Error invoking remote method …: Error: ". */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
