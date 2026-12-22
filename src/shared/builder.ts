import type { Loaded } from './model'
import type { RoutineDefinition, RunRef, SourceDefinition } from './pipeline'

/** A source or routine whose files differ from the last commit in the routines folder. */
export interface DefinitionChange {
  kind: 'source' | 'routine'
  id: string
  /** `new`: not in the last commit yet. */
  state: 'new' | 'changed' | 'deleted'
}

/** Something wrong with a source or routine. */
export interface ValidationProblem {
  kind: 'source' | 'routine'
  id: string
  message: string
}

/** `routines/<id>/routine.md`, read with the pipeline schema. */
export interface RoutineEntry {
  id: string
  definition: RoutineDefinition
  dir: string
  /** Of the file's text. A form sends it back, so main can tell that the file changed since. */
  hash: string
}

/** `sources/<id>/source.md`, read with the pipeline schema. */
export interface SourceEntry {
  id: string
  definition: SourceDefinition
  dir: string
  /** Of the file's text. A form sends it back, so main can tell that the file changed since. */
  hash: string
}

/** What the builder form and the Routines and Sources screens show. */
export interface BuilderDefinitions {
  routines: Loaded<RoutineEntry>
  sources: Loaded<SourceEntry>
  /** Sources and routines with changes that are not saved (committed) yet. */
  unsaved: DefinitionChange[]
}

/** What a builder form or chat is about. */
export interface BuilderTarget {
  kind: 'routine' | 'source'
  id: string
}

/** The source form, sent on submit. */
export interface BuilderSubmitSourceRequest {
  sourceId: string
  /** A new source must not use the id of one that exists. */
  isNew: boolean
  definition: SourceDefinition
  /** "Ask Claude anyway": open the chat even when nothing needs building. */
  askClaude: boolean
  /** The chat that is open for this source, if any. A new list of work goes there. */
  sessionId?: string
}

/** A form's edits, written to its file as I type. Nothing is committed. */
export interface BuilderWriteDraftRequest {
  target: BuilderTarget
  definition: RoutineDefinition | SourceDefinition
  /** The hash of the file the form last saw. Main writes only if the file still has it. */
  expectedHash: string
  /** The open chat, which is told about the change in its next message. */
  sessionId?: string
}

export type BuilderWriteDraftResult =
  | { outcome: 'written'; hash: string }
  /** The file changed since the form last saw it. Nothing was written. */
  | { outcome: 'conflict' }
  /** The chat is answering and can write the same file. Nothing was written. */
  | { outcome: 'busy' }
  | { outcome: 'problems'; problems: string[] }

export interface BuilderDiscardRequest {
  target: BuilderTarget
  /** The chat for it, if one is open. It stops and is closed. */
  sessionId?: string
}

export interface BuilderDiscardResult {
  /** `restored`: the files are as in the last commit. `deleted`: it was never saved, so its folder is gone. */
  outcome: 'restored' | 'deleted'
}

/** The routine form, sent on submit. */
export interface BuilderSubmitRequest {
  routineId: string
  /** A new routine must not use the id of one that exists. */
  isNew: boolean
  definition: RoutineDefinition
  /** "Ask Claude anyway": open the chat even when nothing needs building. */
  askClaude: boolean
  /** The chat that is open for this routine, if any. A new list of work goes there. */
  sessionId?: string
}

/** One thing the builder chat must make before the routine can run. */
export interface BuildTask {
  /** The routine step to build. Unset in a source chat, where the task is the source itself. */
  stepId?: string
  reason: 'new' | 'ask-changed' | 'kind-changed' | 'sources-changed' | 'file-missing'
  /** The prompt or script file the step names. */
  file?: string
  /** One line for the chat, e.g. "Step `analyse` is new: write `analyse.md` from its Ask text." */
  text: string
}

export type BuilderSubmitResult =
  /** Nothing needed building: routine.md is checked and committed. */
  | { outcome: 'saved'; committed: boolean; message: string }
  /** routine.md is written and a builder chat makes the rest. */
  | { outcome: 'chat'; sessionId: string; cwd: string; tasks: BuildTask[] }
  /** Nothing was committed; fix these first. routine.md may be written already. */
  | { outcome: 'problems'; problems: string[] }

/** Which runs a retro that I start myself looks at. */
export type RetroScope =
  | { kind: 'run'; run: RunRef }
  /** The runs for the days from `from` to `to`, both included (YYYY-MM-DD). */
  | { kind: 'period'; from: string; to: string }

/** Opens a builder chat that looks back at runs of a routine with me. */
export interface BuilderStartRetroRequest {
  routineId: string
  scope: RetroScope
}

export interface BuilderStartRetroResult {
  sessionId: string
  cwd: string
  /** How many runs the chat looks at. */
  runs: number
}

export interface BuilderSendRequest {
  sessionId: string
  text: string
}

export interface BuilderSaveResult {
  committed: boolean
  message: string
}

/** One thing that happened in a builder chat, in order. */
export type BuilderEvent =
  | { type: 'user'; text: string }
  | { type: 'turn-start' }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; detail: string }
  | { type: 'tool-result'; id: string; isError: boolean }
  | {
      type: 'turn-end'
      status: 'success' | 'error' | 'usage-limit' | 'cancelled'
      error?: string
      /** The Claude session to resume, e.g. from "Open in terminal". */
      claudeSessionId?: string
    }
  | { type: 'validation'; changes: DefinitionChange[]; problems: ValidationProblem[] }
  | { type: 'saved'; committed: boolean; message: string }
  | { type: 'notice'; level: 'info' | 'error'; text: string }

export interface BuilderEventPayload {
  sessionId: string
  event: BuilderEvent
}
