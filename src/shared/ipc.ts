/**
 * The single list of IPC channels between main and renderer.
 *
 * To add a channel: add an entry to `ipcChannels` below, then register its
 * handler in main with `handle()` from `src/main/ipc.ts`. The preload bridge
 * and `window.daybreak` pick it up from here, typed, with no other edits.
 *
 * Events (main -> renderer pushes) work the same way through `ipcEvents`
 * and `send()` / `window.daybreak.on()`.
 */

import type {
  BuilderDefinitions,
  BuilderDiscardRequest,
  BuilderStartRetroRequest,
  BuilderStartRetroResult,
  BuilderWriteDraftRequest,
  BuilderWriteDraftResult,
  BuilderDiscardResult,
  BuilderSubmitSourceRequest,
  BuilderEventPayload,
  BuilderSaveResult,
  BuilderSendRequest,
  BuilderSubmitRequest,
  BuilderSubmitResult
} from './builder'
import { boardIpcChannels, boardIpcEvents } from './board/ipc'
import type { Loaded, Routine, Source, SourceDataFile } from './model'
import type { Run, RunFile, RunFilter, RunRef, Thing } from './pipeline'

/** A run to show, on the step that waits for me (a run can wait at two steps at once). */
export interface RunToOpen {
  ref: RunRef
  stepId: string
}

/** Unset: a plain toast. */
export type ToastTone = 'error'
import type { RunsStatus } from './runs'
import type { SchedulerStatus } from './scheduler'
import type { Settings, SettingsPatch } from './settings'
import type { TerminalOpenRequest, TerminalOpenResult } from './terminal'

// Values only exist so the preload can check channel names at runtime;
// the types carry the request and response shapes.
function channel<Request, Response>(): { request: Request; response: Response } {
  return {} as { request: Request; response: Response }
}

function event<Payload>(): { payload: Payload } {
  return {} as { payload: Payload }
}

export const ipcChannels = {
  'app:getVersion': channel<void, string>(),
  'routines:list': channel<void, Loaded<Routine>>(),
  /** The folder routines, sources and their data live in. */
  'routines:folder': channel<void, string>(),
  'sources:list': channel<void, Loaded<Source>>(),
  'terminal:open': channel<TerminalOpenRequest, TerminalOpenResult>(),
  /** Opens an http(s) URL in the default browser. Rejects any other scheme. */
  'shell:openExternal': channel<string, void>(),
  /** Opens a file or folder with its default app. */
  'shell:openPath': channel<string, void>(),
  'runs:status': channel<void, RunsStatus>(),
  /** Pauses or resumes a routine: writes `paused` in its routine.md and commits. */
  'routines:setPaused': channel<{ routineId: string; paused: boolean }, void>(),
  'scheduler:status': channel<void, SchedulerStatus>(),
  /** The newest data file of a source, or null when it has none. */
  'sources:latestData': channel<string, SourceDataFile | null>(),
  /** Runs one source for its current period, replacing its data. Answers when it is done. */
  'sources:runNow': channel<string, { period: string }>(),
  'settings:get': channel<void, Settings>(),
  /** Saves and applies the changed fields; answers with the full settings. */
  'settings:update': channel<SettingsPatch, Settings>(),
  /** Routines and sources read with the pipeline schemas, for the builder form and the Routines and Sources screens. */
  'builder:definitions': channel<void, BuilderDefinitions>(),
  /**
   * Writes routine.md from the builder form. Commits when nothing needs building;
   * otherwise starts (or continues) a builder chat with the list of what to build.
   */
  'builder:submit': channel<BuilderSubmitRequest, BuilderSubmitResult>(),
  /**
   * Writes source.md from the source form, keeping its prompt. Commits when
   * nothing needs building; otherwise starts (or continues) a builder chat.
   */
  'builder:submitSource': channel<BuilderSubmitSourceRequest, BuilderSubmitResult>(),
  /** Writes a form's edits to its file, without a commit or a chat turn. */
  'builder:writeDraft': channel<BuilderWriteDraftRequest, BuilderWriteDraftResult>(),
  /** Opens a builder chat that looks back at runs of a routine with me. */
  'builder:startRetro': channel<BuilderStartRetroRequest, BuilderStartRetroResult>(),
  /**
   * Puts a routine's or source's files back as they are in the last commit, or
   * deletes its folder when it was never saved. Closes its chat.
   */
  'builder:discard': channel<BuilderDiscardRequest, BuilderDiscardResult>(),
  /** Answers once the turn has started; the reply streams as `builder:event`. */
  'builder:send': channel<BuilderSendRequest, void>(),
  /** Validates, rebuilds CATALOG.md and commits. Rejects when the files have problems. */
  'builder:save': channel<string, BuilderSaveResult>(),
  'builder:cancel': channel<string, void>(),

  // ---------- Pipeline runs (see pipeline.ts) ----------
  /** Newest first. */
  'pipeline:list': channel<RunFilter, Loaded<Run>>(),
  /** Routine ids, the one with the newest run first. Routines that never ran are left out. */
  'pipeline:routinesByLastRun': channel<void, string[]>(),
  /** null when the run does not exist. */
  'pipeline:get': channel<RunRef, Run | null>(),
  /** Starts a run now. `fresh`: sources run even when they have cached data. Answers once it has started. */
  'pipeline:start': channel<{ routineId: string; fresh?: boolean }, RunRef>(),
  /** Passes an approve gate with the things I approved, after my edits. An empty list skips to the report. */
  'pipeline:approve': channel<{ ref: RunRef; stepId: string; things: Thing[] }, RunFile>(),
  /** Done on the report, with my optional "What could be better?" note. */
  'pipeline:done': channel<{ ref: RunRef; feedback?: string }, RunFile>(),
  'pipeline:dismiss': channel<RunRef, RunFile>(),
  /** How many runs a new run of the routine would replace while they wait at their gate. */
  'pipeline:replacedAtGate': channel<string, number>(),
  /** The last day an approved run of the routine covered, or null when there is none. */
  'pipeline:coveredUntil': channel<string, string | null>(),
  /** Runs the pipeline again from this step, and keeps the outputs of the steps before it. */
  'pipeline:retryFrom': channel<{ ref: RunRef; stepId: string }, RunFile>(),
  /** Shows the herdr tab of an interactive step. */
  'pipeline:focusStep': channel<{ ref: RunRef; stepId: string }, void>(),
  /** The text of one step's output file, e.g. to show a step in the step bar. null when it has none. */
  'pipeline:stepOutput': channel<{ ref: RunRef; stepId: string }, string | null>(),

  // ---------- Board (see src/shared/board/ipc.ts) ----------
  ...boardIpcChannels
}

export const ipcEvents = {
  'app:focusChanged': event<{ focused: boolean }>(),
  /** Sent instead of an OS notification while the window is focused. */
  'notifications:toast': event<{
    title: string
    body: string
    open?: RunToOpen
    tone?: ToastTone
  }>(),
  /** A click on an OS notification: show this run. */
  'pipeline:open': event<RunToOpen>(),
  'runs:changed': event<RunsStatus>(),
  'builder:event': event<BuilderEventPayload>(),
  /** A file under sources/ or routines/ changed, or a commit saved them. Reload the lists. */
  'builder:definitionsChanged': event<Record<string, never>>(),
  /** Runs were created or changed state. Empty `refs` means "reload everything". */
  'pipeline:changed': event<{ refs: RunRef[] }>(),
  ...boardIpcEvents
}

export type IpcChannels = typeof ipcChannels
export type IpcChannel = keyof IpcChannels
export type IpcRequest<C extends IpcChannel> = IpcChannels[C]['request']
export type IpcResponse<C extends IpcChannel> = IpcChannels[C]['response']

export type IpcEvents = typeof ipcEvents
export type IpcEvent = keyof IpcEvents
export type IpcEventPayload<E extends IpcEvent> = IpcEvents[E]['payload']

/** Lets channels without a request be called with no argument. */
export type IpcArgs<C extends IpcChannel> = IpcRequest<C> extends void ? [] : [IpcRequest<C>]

export function isIpcChannel(name: string): name is IpcChannel {
  return Object.hasOwn(ipcChannels, name)
}

export function isIpcEvent(name: string): name is IpcEvent {
  return Object.hasOwn(ipcEvents, name)
}

/** The API the preload exposes as `window.daybreak`. */
export interface DaybreakApi {
  invoke<C extends IpcChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResponse<C>>
  /** Returns a function that removes the listener. */
  on<E extends IpcEvent>(event: E, listener: (payload: IpcEventPayload<E>) => void): () => void
}
