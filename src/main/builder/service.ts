import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BuildTask,
  BuilderDefinitions,
  BuilderDiscardRequest,
  BuilderDiscardResult,
  BuilderEvent,
  BuilderSaveResult,
  BuilderStartRetroRequest,
  BuilderStartRetroResult,
  BuilderSubmitRequest,
  BuilderSubmitResult,
  BuilderSubmitSourceRequest,
  BuilderTarget,
  BuilderWriteDraftRequest,
  BuilderWriteDraftResult,
  DefinitionChange,
  ValidationProblem
} from '@shared/builder'
import { RoutineDefinition, SourceDefinition, flatSteps } from '@shared/pipeline'
import {
  builderRunOptions,
  newSessionId,
  startClaudeRun,
  type ClaudeEvent,
  type ClaudeRun,
  type GuardLocation
} from '../claude'
import type { ClaudeEnvironment, RetroRunInfo } from '../pipeline'
import { runGit, type GitRunner } from '../routines/git'
import {
  SOURCE_SCRIPT,
  committedRoutine,
  committedSource,
  definitionFileHash,
  exists,
  makeScriptsExecutable,
  readDefinitions,
  readRoutines,
  routineMarkdown,
  sourceBody,
  sourceMarkdown,
  stepFiles,
  textHash,
  writeRoutine,
  writeSource
} from './definitions'
import {
  buildMessage,
  buildShown,
  formNote,
  isFormNote,
  retroMessage,
  retroShown,
  savedNote,
  validationNote
} from './prompts'
import { buildTasks, sourceTasks } from './tasks'
import { validateDefinitions } from './validate'

/** The parts of the routines folder the builder needs: where it is, and its git history. */
export interface BuilderRepo {
  readonly root: string
  changedDefinitions(): Promise<DefinitionChange[]>
  commitDefinitions(message: string): Promise<boolean>
  /** Puts the folder back as in the last commit, or deletes it when it was never committed. */
  discardDefinition(kind: BuilderTarget['kind'], id: string): Promise<'restored' | 'deleted'>
}

export interface BuilderServiceOptions {
  repo: BuilderRepo
  guard: GuardLocation
  claude: () => Promise<ClaudeEnvironment>
  /** Rebuilds CATALOG.md. A failure is shown in the chat but doesn't stop it. */
  rebuildCatalog: () => Promise<unknown>
  systemPrompt: () => Promise<string>
  emit: (sessionId: string, event: BuilderEvent) => void
  /** Sources or routines may have changed on disk or in git, so the screens should reload them. */
  definitionsChanged: () => void
  /** The runs of a routine that a retro I start myself looks at, newest first. */
  retroRuns: (
    routineId: string,
    scope: BuilderStartRetroRequest['scope']
  ) => Promise<RetroRunInfo[]>
  model: string
  /** A chat turn that takes longer is cancelled. */
  turnTimeoutMs: number
  git?: GitRunner
}

interface Session {
  id: string
  claudeSessionId: string
  /** The Claude session exists, so the next turn resumes it. */
  started: boolean
  target: BuilderTarget
  run?: ClaudeRun
  turn?: Promise<void>
  /** Told to the builder at the start of the next message. */
  notes: string[]
}

const DISPLAY_LIMIT = 80
const ID = /^[a-z0-9][a-z0-9-]*$/

type CommitOutcome =
  { ok: true; committed: boolean; message: string } | { ok: false; problems: ValidationProblem[] }

/**
 * The builder: the form writes routine.md, and a chat builds what the form
 * can't (prompts and scripts). Each chat message is one `claude -p` run in
 * the routines folder, resuming the chat's Claude session. The run may read
 * anything but write only under `sources/` and `routines/`, and remove files
 * only in the folder it builds (the guard hook).
 */
export class BuilderService {
  private readonly sessions = new Map<string, Session>()

  constructor(private readonly options: BuilderServiceOptions) {}

  async definitions(): Promise<BuilderDefinitions> {
    const [read, unsaved] = await Promise.all([
      readDefinitions(this.options.repo.root),
      this.options.repo.changedDefinitions()
    ])
    return { ...read, unsaved }
  }

  /**
   * Writes routine.md from the form. When nothing needs building, checks and
   * commits it. Otherwise opens a chat (or uses the open one) with the list
   * of what to build. `turn` is the chat's first turn, for tests.
   */
  async submit(
    request: BuilderSubmitRequest
  ): Promise<BuilderSubmitResult & { turn?: Promise<void> }> {
    const { root } = this.options.repo
    const { routineId } = request
    if (!ID.test(routineId)) {
      return { outcome: 'problems', problems: ['The routine id must be kebab-case.'] }
    }
    const parsed = RoutineDefinition.safeParse(request.definition)
    if (!parsed.success) {
      return { outcome: 'problems', problems: parsed.error.issues.map(issueText) }
    }
    const definition = parsed.data
    const session = request.sessionId ? this.session(request.sessionId) : undefined
    if (session?.run || session?.turn) throw new Error('Wait for the builder to finish first')

    const problems = await this.formProblems(routineId, request.isNew, definition)
    if (problems.length > 0) return { outcome: 'problems', problems }

    await writeRoutine(root, routineId, definition)
    await makeScriptsExecutable(join(root, 'routines', routineId), definition)
    const tasks = await this.routineTasks(routineId, definition)

    this.options.definitionsChanged()
    return this.handOff(request, session, {
      target: { kind: 'routine', id: routineId },
      title: definition.title,
      text: routineMarkdown(definition),
      tasks
    })
  }

  /**
   * Writes source.md from the source form and keeps its prompt. When nothing
   * needs building, checks and commits it. Otherwise opens a chat (or uses
   * the open one) with what to build. `turn` is the chat's first turn, for tests.
   */
  async submitSource(
    request: BuilderSubmitSourceRequest
  ): Promise<BuilderSubmitResult & { turn?: Promise<void> }> {
    const { root } = this.options.repo
    const { sourceId } = request
    if (!ID.test(sourceId)) {
      return { outcome: 'problems', problems: ['The source id must be kebab-case.'] }
    }
    const parsed = SourceDefinition.safeParse(request.definition)
    if (!parsed.success) {
      return { outcome: 'problems', problems: parsed.error.issues.map(issueText) }
    }
    const definition = parsed.data
    const session = request.sessionId ? this.session(request.sessionId) : undefined
    if (session?.run || session?.turn) throw new Error('Wait for the builder to finish first')
    if (request.isNew && (await exists(join(root, 'sources', sourceId)))) {
      return {
        outcome: 'problems',
        problems: [`A source with the id "${sourceId}" already exists.`]
      }
    }

    const body = await sourceBody(root, sourceId)
    await writeSource(root, sourceId, definition, body)
    const tasks = await this.sourceBuildTasks(sourceId, definition, body)
    this.options.definitionsChanged()
    return this.handOff(request, session, {
      target: { kind: 'source', id: sourceId },
      title: definition.title,
      text: sourceMarkdown(definition, body),
      tasks
    })
  }

  /**
   * Writes a form's edits as I type, with no commit and no chat turn. The
   * chat's Save commits what is on disk, so the form's edits must be there.
   * The open chat hears about the change at the start of its next message.
   */
  async writeDraft(request: BuilderWriteDraftRequest): Promise<BuilderWriteDraftResult> {
    const { root } = this.options.repo
    const { target, sessionId } = request
    if (!ID.test(target.id)) throw new Error(`Invalid id: ${target.id}`)
    const session = sessionId ? this.session(sessionId) : undefined
    // The chat can be writing the same file in this turn.
    if (session?.run || session?.turn) return { outcome: 'busy' }
    const current = await definitionFileHash(root, target.kind, target.id)
    if (current === undefined || current !== request.expectedHash) return { outcome: 'conflict' }

    let hash: string
    let text: string
    let tasks: BuildTask[]
    if (target.kind === 'routine') {
      const parsed = RoutineDefinition.safeParse(request.definition)
      if (!parsed.success) {
        return { outcome: 'problems', problems: parsed.error.issues.map(issueText) }
      }
      const problems = await this.formProblems(target.id, false, parsed.data)
      if (problems.length > 0) return { outcome: 'problems', problems }
      await writeRoutine(root, target.id, parsed.data)
      await makeScriptsExecutable(join(root, 'routines', target.id), parsed.data)
      text = routineMarkdown(parsed.data)
      hash = textHash(text)
      tasks = session ? await this.routineTasks(target.id, parsed.data) : []
    } else {
      const parsed = SourceDefinition.safeParse(request.definition)
      if (!parsed.success) {
        return { outcome: 'problems', problems: parsed.error.issues.map(issueText) }
      }
      const body = await sourceBody(root, target.id)
      hash = await writeSource(root, target.id, parsed.data, body)
      text = sourceMarkdown(parsed.data, body)
      tasks = session ? await this.sourceBuildTasks(target.id, parsed.data, body) : []
    }
    if (session) {
      // Only the newest form edit matters to the chat.
      session.notes = session.notes.filter((note) => !isFormNote(note, target))
      session.notes.push(formNote(target, tasks, text))
    }
    this.options.definitionsChanged()
    return { outcome: 'written', hash }
  }

  private async routineTasks(
    routineId: string,
    definition: RoutineDefinition
  ): Promise<BuildTask[]> {
    const { root } = this.options.repo
    const dir = join(root, 'routines', routineId)
    const missing = new Set<string>()
    for (const { file } of stepFiles(definition)) {
      if (!(await exists(join(dir, file)))) missing.add(file)
    }
    const before = await committedRoutine(root, routineId, this.options.git ?? runGit)
    return buildTasks(before, definition, missing)
  }

  private async sourceBuildTasks(
    sourceId: string,
    definition: SourceDefinition,
    body: string
  ): Promise<BuildTask[]> {
    const { root } = this.options.repo
    const missing =
      definition.kind === 'script'
        ? !(await hasText(join(root, 'sources', sourceId, SOURCE_SCRIPT)))
        : body === ''
    const before = await committedSource(root, sourceId, this.options.git ?? runGit)
    return sourceTasks(sourceId, before, definition, missing)
  }

  /**
   * Throws away the unsaved changes of one routine or source, and closes its
   * chat, so the chat can't write the files again.
   */
  async discard(request: BuilderDiscardRequest): Promise<BuilderDiscardResult> {
    const { target, sessionId } = request
    if (!ID.test(target.id)) throw new Error(`Invalid id: ${target.id}`)
    const session = sessionId ? this.sessions.get(sessionId) : undefined
    if (session && sessionId) {
      session.run?.cancel()
      await session.turn
      this.sessions.delete(sessionId)
    }
    const outcome = await this.options.repo.discardDefinition(target.kind, target.id)
    this.options.definitionsChanged()
    return { outcome }
  }

  /** Commits when nothing needs building and I didn't ask for the chat; otherwise sends the work to a chat. */
  private async handOff(
    request: { askClaude: boolean },
    session: Session | undefined,
    work: { target: BuilderTarget; title: string; text: string; tasks: BuildTask[] }
  ): Promise<BuilderSubmitResult & { turn?: Promise<void> }> {
    const { target, title, text, tasks } = work
    const { root } = this.options.repo
    if (tasks.length === 0 && !request.askClaude) {
      const outcome = await this.commitChanges()
      if (!outcome.ok) {
        return { outcome: 'problems', problems: outcome.problems.map(problemText) }
      }
      if (session) this.afterSave(session, outcome)
      return { outcome: 'saved', committed: outcome.committed, message: outcome.message }
    }

    if (session) {
      session.target = target
      // This turn tells the chat about the form, so an older note would only repeat it.
      session.notes = session.notes.filter((note) => !isFormNote(note, target))
      const turn = this.startTurn(session, formNote(target, tasks, text), buildShown(target, tasks))
      return { outcome: 'chat', sessionId: session.id, cwd: root, tasks, turn }
    }
    const created: Session = {
      id: randomUUID(),
      claudeSessionId: newSessionId(),
      started: false,
      target,
      notes: []
    }
    this.sessions.set(created.id, created)
    await this.rebuildCatalog(created.id)
    const turn = this.startTurn(
      created,
      buildMessage({ target, title, text, tasks }),
      buildShown(target, tasks)
    )
    return { outcome: 'chat', sessionId: created.id, cwd: root, tasks, turn }
  }

  /**
   * Opens a chat about the routine that starts with a look back at some of
   * its runs. `turn` is the chat's first turn, for tests.
   */
  async startRetro(
    request: BuilderStartRetroRequest
  ): Promise<BuilderStartRetroResult & { turn?: Promise<void> }> {
    const { routineId, scope } = request
    if (!ID.test(routineId)) throw new Error(`Invalid id: ${routineId}`)
    const routine = (await readRoutines(this.options.repo.root)).entries.find(
      (entry) => entry.id === routineId
    )
    if (!routine) throw new Error(`There is no routine ${routineId}`)
    const runs = await this.options.retroRuns(routineId, scope)
    if (runs.length === 0) throw new Error('No runs of this routine in that period')

    const session: Session = {
      id: randomUUID(),
      claudeSessionId: newSessionId(),
      started: false,
      target: { kind: 'routine', id: routineId },
      notes: []
    }
    this.sessions.set(session.id, session)
    await this.rebuildCatalog(session.id)
    const turn = this.startTurn(
      session,
      retroMessage({ routineId, title: routine.definition.title, runs }),
      retroShown(routineId, runs)
    )
    return { sessionId: session.id, cwd: this.options.repo.root, runs: runs.length, turn }
  }

  /** Sends my message. Rejects while a turn is still going. */
  send(sessionId: string, text: string): { turn: Promise<void> } {
    const session = this.session(sessionId)
    if (text.trim() === '') throw new Error('The message is empty')
    return { turn: this.startTurn(session, text, text) }
  }

  cancel(sessionId: string): void {
    this.session(sessionId).run?.cancel()
  }

  /** Validates and commits the changed sources and routines, then rebuilds CATALOG.md. */
  async save(sessionId: string): Promise<BuilderSaveResult> {
    const session = this.session(sessionId)
    if (session.turn) throw new Error('Wait for the builder to finish first')
    const outcome = await this.commitChanges()
    if (!outcome.ok) {
      this.emit(session, {
        type: 'validation',
        changes: await this.options.repo.changedDefinitions(),
        problems: outcome.problems
      })
      throw new Error(`Fix these first: ${outcome.problems.map(problemText).join('; ')}`)
    }
    this.afterSave(session, outcome)
    return { committed: outcome.committed, message: outcome.message }
  }

  /** Waits for the current turn, for tests and shutdown. */
  async idle(sessionId: string): Promise<void> {
    await this.session(sessionId).turn
  }

  dispose(): void {
    for (const session of this.sessions.values()) session.run?.cancel()
    this.sessions.clear()
  }

  // ---------- Saving ----------

  private async formProblems(
    routineId: string,
    isNew: boolean,
    definition: RoutineDefinition
  ): Promise<string[]> {
    const { routines, sources } = await this.definitions()
    const problems: string[] = []
    const taken =
      routines.entries.some((r) => r.id === routineId) ||
      routines.errors.some((r) => r.id === routineId) ||
      (await exists(join(this.options.repo.root, 'routines', routineId)))
    if (isNew && taken) problems.push(`A routine with the id "${routineId}" already exists.`)
    const known = new Set(sources.entries.map((s) => s.id))
    for (const step of flatSteps(definition.steps)) {
      if (step.type !== 'source') continue
      for (const id of step.sources) {
        if (!known.has(id)) problems.push(`Step "${step.id}" reads an unknown source: ${id}.`)
      }
    }
    return problems
  }

  private async commitChanges(): Promise<CommitOutcome> {
    const { repo } = this.options
    const changes = await repo.changedDefinitions()
    if (changes.length === 0) return { ok: true, committed: false, message: 'Nothing to save' }
    const routines = await readRoutines(repo.root)
    for (const routine of routines.entries) {
      if (changes.some((c) => c.kind === 'routine' && c.id === routine.id)) {
        await makeScriptsExecutable(routine.dir, routine.definition)
      }
    }
    const problems = await validateDefinitions(repo.root, changes)
    if (problems.length > 0) return { ok: false, problems }
    const message = commitMessage(changes)
    const committed = await repo.commitDefinitions(message)
    // Not awaited: it checks every MCP server, which can take many seconds. The catalog only helps
    // the builder chat, which makes its own first; this one goes into the next commit.
    void this.options.rebuildCatalog().catch(() => undefined)
    // A commit changes no file, but it turns a draft into a saved routine.
    if (committed) this.options.definitionsChanged()
    return { ok: true, committed, message }
  }

  private afterSave(session: Session, outcome: { committed: boolean; message: string }): void {
    if (outcome.committed) session.notes.push(savedNote(outcome.message))
    this.emit(session, { type: 'saved', committed: outcome.committed, message: outcome.message })
  }

  // ---------- Turns ----------

  private startTurn(session: Session, prompt: string, shown: string): Promise<void> {
    if (session.run || session.turn) throw new Error('The builder is still answering')
    const turn = this.runTurn(session, prompt, shown).finally(() => {
      session.turn = undefined
    })
    session.turn = turn
    return turn
  }

  private async runTurn(session: Session, text: string, shown: string): Promise<void> {
    this.emit(session, { type: 'user', text: shown })
    this.emit(session, { type: 'turn-start' })
    const notes = session.notes.splice(0)
    const prompt = notes.length > 0 ? `${notes.join('\n\n')}\n\n${text}` : text

    let environment: ClaudeEnvironment
    let systemPrompt: string
    try {
      environment = await this.options.claude()
      systemPrompt = await this.options.systemPrompt()
    } catch (error) {
      session.notes.unshift(...notes)
      this.emit(session, { type: 'turn-end', status: 'error', error: errorText(error) })
      return
    }

    const run = startClaudeRun({
      prompt,
      cwd: this.options.repo.root,
      binary: environment.binary,
      env: environment.env,
      model: this.options.model,
      session: session.started
        ? { mode: 'resume', id: session.claudeSessionId }
        : { mode: 'new', id: session.claudeSessionId },
      appendSystemPrompt: systemPrompt,
      ...builderRunOptions(
        this.options.guard,
        this.options.repo.root,
        join(
          this.options.repo.root,
          session.target.kind === 'routine' ? 'routines' : 'sources',
          session.target.id
        )
      )
    })
    session.run = run
    const unsubscribe = run.onEvent((event) => this.forward(session, event))
    const timer = setTimeout(() => run.cancel(), this.options.turnTimeoutMs)
    const outcome = await run.done
    clearTimeout(timer)
    unsubscribe()
    session.run = undefined
    if (outcome.sessionId && session.started) session.claudeSessionId = outcome.sessionId

    this.emit(session, {
      type: 'turn-end',
      status: outcome.status,
      error: outcome.error,
      claudeSessionId: session.started ? session.claudeSessionId : undefined
    })
    this.options.definitionsChanged()
    await this.validate(session)
  }

  private forward(session: Session, event: ClaudeEvent): void {
    switch (event.type) {
      case 'init':
        session.started = true
        session.claudeSessionId = event.sessionId
        break
      case 'text':
        if (event.parentToolUseId === null) this.emit(session, { type: 'text', text: event.text })
        break
      case 'tool-use':
        if (event.parentToolUseId === null) {
          this.emit(session, {
            type: 'tool',
            id: event.id,
            name: event.name,
            detail: toolDetail(event.input, this.options.repo.root)
          })
        }
        break
      case 'tool-result':
        if (event.parentToolUseId === null) {
          this.emit(session, { type: 'tool-result', id: event.toolUseId, isError: event.isError })
        }
        break
      case 'assistant-error':
        this.emit(session, { type: 'notice', level: 'error', text: event.text || event.error })
        break
    }
  }

  /** Shows problems in the chat and queues them for the builder. */
  private async validate(session: Session): Promise<void> {
    try {
      const changes = await this.options.repo.changedDefinitions()
      if (changes.length === 0) return
      const problems = await validateDefinitions(this.options.repo.root, changes)
      this.emit(session, { type: 'validation', changes, problems })
      if (problems.length > 0) session.notes.push(validationNote(problems))
    } catch (error) {
      this.emit(session, { type: 'notice', level: 'error', text: errorText(error) })
    }
  }

  // ---------- Helpers ----------

  private async rebuildCatalog(sessionId: string): Promise<void> {
    try {
      await this.options.rebuildCatalog()
    } catch (error) {
      this.options.emit(sessionId, {
        type: 'notice',
        level: 'error',
        text: `Could not update CATALOG.md: ${errorText(error)}`
      })
    }
  }

  private session(sessionId: string): Session {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`No builder chat ${sessionId}`)
    return session
  }

  private emit(session: Session, event: BuilderEvent): void {
    this.options.emit(session.id, event)
  }
}

export function commitMessage(changes: DefinitionChange[]): string {
  const verb = (c: DefinitionChange): string =>
    c.state === 'new' ? 'Add' : c.state === 'deleted' ? 'Remove' : 'Update'
  const routines = changes.filter((c) => c.kind === 'routine')
  const sources = changes.filter((c) => c.kind === 'source')
  const main = routines.length > 0 ? routines : sources
  const kind = routines.length > 0 ? 'routine' : 'source'
  const head =
    main.length === 1
      ? `${verb(main[0])} ${kind} ${main[0].id}`
      : `Update ${kind}s ${main.map((c) => c.id).join(', ')}`
  if (routines.length === 0 || sources.length === 0) return head
  const label = sources.length === 1 ? 'source' : 'sources'
  return `${head} with ${label} ${sources.map((c) => c.id).join(', ')}`
}

async function hasText(path: string): Promise<boolean> {
  try {
    return (await readFile(path, 'utf8')).trim() !== ''
  } catch {
    return false
  }
}

function problemText(problem: ValidationProblem): string {
  return `${problem.kind} ${problem.id}: ${problem.message}`
}

function issueText(issue: { path: PropertyKey[]; message: string }): string {
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message
}

/** One short line about a tool call, e.g. the file it read. */
function toolDetail(input: unknown, root: string): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  const value = ['file_path', 'path', 'pattern', 'query', 'url', 'command']
    .map((key) => record[key])
    .find((v): v is string => typeof v === 'string')
  if (!value) return ''
  const short = value.startsWith(`${root}/`) ? value.slice(root.length + 1) : value
  return short.length > DISPLAY_LIMIT ? `${short.slice(0, DISPLAY_LIMIT - 1)}…` : short
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
