import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import {
  PeriodKey,
  RoutineDefinition as LegacyRoutineDefinition,
  type Loaded,
  type LoadError,
  type Routine,
  type SourceDataFile
} from '@shared/model'
import { RoutineDefinition, SourceDefinition, flatSteps, type Step } from '@shared/pipeline'
import type { DefinitionChange } from '@shared/builder'
import { parseFrontmatter } from './frontmatter'
import { runGit, type GitRunner } from './git'

/**
 * `~/routines` when it already exists (setups from before the app kept its
 * own), else a folder in Daybreak's app data, so nothing new lands in home.
 */
export function defaultRoutinesRoot(
  home = homedir(),
  exists: (path: string) => boolean = existsSync
): string {
  const old = join(home, 'routines')
  return exists(old) ? old : join(home, 'Library', 'Application Support', 'Daybreak', 'routines')
}

const DAY_MS = 24 * 60 * 60 * 1000
const DATA_KEEP_DAYS = 90
const DEFINITION_PATHS = ['sources', 'routines', 'CATALOG.md', '.gitignore']
const IGNORED = ['data/', 'runs/', '.daybreak/']
const ID = /^[a-z0-9][a-z0-9-]*$/

export interface RoutinesRepoOptions {
  root?: string
  git?: GitRunner
  now?: () => Date
}

export type ChangedDefinition = DefinitionChange

/** `sources/<id>/`: the frontmatter of source.md, and its body as the prompt. */
export interface PipelineSource {
  id: string
  definition: SourceDefinition
  prompt: string
  dir: string
}

/** `routines/<id>/`: the frontmatter of routine.md, and its body as the description. */
export interface PipelineRoutine {
  id: string
  definition: RoutineDefinition
  description: string
  dir: string
}

const NO_STEPS =
  'This routine has no "steps:" list. Routines are pipelines now: list the steps in routine.md (see docs/design.md).'

export class RoutinesRepo {
  readonly root: string
  private readonly git: GitRunner
  private readonly now: () => Date

  constructor(options: RoutinesRepoOptions = {}) {
    this.root = options.root ?? defaultRoutinesRoot()
    this.git = options.git ?? runGit
    this.now = options.now ?? (() => new Date())
  }

  /** Creates the folder layout and a local git repo. Safe to call on every start. */
  async ensure(): Promise<void> {
    for (const dir of ['sources', 'routines', 'data', 'runs']) {
      await mkdir(join(this.root, dir), { recursive: true })
    }
    if (!(await exists(join(this.root, '.git')))) {
      await this.gitOrThrow(['init', '--quiet'])
    }
    const gitignore = join(this.root, '.gitignore')
    const current = (await exists(gitignore)) ? await readFile(gitignore, 'utf8') : ''
    const lines = current.split(/\r?\n/)
    const missing = IGNORED.filter((line) => !lines.includes(line))
    if (!current) {
      await writeFile(gitignore, `${IGNORED.join('\n')}\n`)
    } else if (missing.length > 0) {
      const separator = current.endsWith('\n') ? '' : '\n'
      await writeFile(gitignore, `${current}${separator}${missing.join('\n')}\n`)
    }
    // Only .gitignore: a routine that is still in the builder must stay uncommitted, because
    // only saved (committed) routines run on their schedule.
    await this.gitOrThrow(['add', '--', '.gitignore'])
    const changed = await this.git(['diff', '--cached', '--quiet', '--', '.gitignore'], this.root)
    if (changed.code !== 0) {
      await this.gitOrThrow([
        'commit',
        '--quiet',
        '--no-verify',
        '-m',
        'Set up routines folder',
        '--',
        '.gitignore'
      ])
    }
  }

  /**
   * Routines whose routine.md is in the last commit, i.e. saved by the builder.
   * A routine that only exists on disk is a draft: the form wrote it, but I
   * have not saved it yet.
   */
  async savedRoutineIds(): Promise<Set<string>> {
    const listed = await this.git(
      ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'routines'],
      this.root
    )
    // No commit yet: nothing is saved.
    if (listed.code !== 0) return new Set()
    const ids = listed.stdout
      .split('\n')
      .map((line) => /^routines\/([^/]+)\/routine\.md$/.exec(line.trim())?.[1])
      .filter((id): id is string => id !== undefined)
    return new Set(ids)
  }

  /**
   * Saved routines whose files differ from the last commit, or that use a
   * source whose files differ: I am editing them, so their scheduled runs wait.
   */
  async editedRoutineIds(): Promise<Set<string>> {
    const changes = await this.changedDefinitions()
    if (changes.length === 0) return new Set()
    const saved = await this.savedRoutineIds()
    const edited = new Set(
      changes.filter((c) => c.kind === 'routine' && saved.has(c.id)).map((c) => c.id)
    )
    const sources = new Set(changes.filter((c) => c.kind === 'source').map((c) => c.id))
    if (sources.size === 0) return edited
    for (const routine of (await this.listPipelineRoutines()).entries) {
      if (!saved.has(routine.id)) continue
      const uses = flatSteps(routine.definition.steps).some(
        (step) => step.type === 'source' && step.sources.some((id) => sources.has(id))
      )
      if (uses) edited.add(routine.id)
    }
    return edited
  }

  /**
   * Throws away the unsaved changes in `routines/<id>/` or `sources/<id>/`
   * only. A folder with nothing in the last commit is a draft and is deleted.
   */
  async discardDefinition(kind: 'routine' | 'source', id: string): Promise<'restored' | 'deleted'> {
    const folder = `${kind === 'routine' ? 'routines' : 'sources'}/${checkId(id)}`
    const committed = await this.gitOrThrow(['ls-tree', '-r', '--name-only', 'HEAD', '--', folder])
    // Unstage first, so nothing of this folder is left in the index for the next commit.
    await this.git(['reset', '--quiet', '--', folder], this.root)
    if (committed.trim() === '') {
      await rm(join(this.root, folder), { recursive: true, force: true })
      return 'deleted'
    }
    await this.gitOrThrow(['restore', '--source=HEAD', '--staged', '--worktree', '--', folder])
    await this.gitOrThrow(['clean', '-fdq', '--', folder])
    return 'restored'
  }

  // ---------- Definitions ----------

  async listSources(): Promise<Loaded<PipelineSource>> {
    return this.loadAll('sources', (id, dir) => this.readSource(id, dir))
  }

  async listPipelineRoutines(): Promise<Loaded<PipelineRoutine>> {
    return this.loadAll('routines', (id, dir) => this.readRoutine(id, dir))
  }

  /** One routine, or a plain-words error when it is missing or can't be read. */
  async getRoutine(routineId: string): Promise<PipelineRoutine> {
    const routines = await this.listPipelineRoutines()
    const routine = routines.entries.find((r) => r.id === routineId)
    if (routine) return routine
    const loadError = routines.errors.find((e) => e.id === routineId)
    throw new Error(
      loadError
        ? `Routine ${routineId} could not be read: ${loadError.error}`
        : `Unknown routine: ${routineId}`
    )
  }

  /**
   * @deprecated The old routine shape, for the screens and the builder that
   * still use it. Made from the pipeline routines; remove once nothing reads it.
   */
  async listRoutines(): Promise<Loaded<Routine>> {
    const { entries, errors } = await this.listPipelineRoutines()
    return { entries: entries.map(legacyRoutine), errors }
  }

  private async readSource(id: string, dir: string): Promise<PipelineSource> {
    const { data, body } = parseFrontmatter(await readRequired(dir, 'source.md'))
    return { id, definition: parseWith(SourceDefinition, data), prompt: body, dir }
  }

  private async readRoutine(id: string, dir: string): Promise<PipelineRoutine> {
    const { data, body } = parseFrontmatter(await readRequired(dir, 'routine.md'))
    if (!data || typeof data !== 'object' || !('steps' in data)) throw new Error(NO_STEPS)
    return { id, definition: parseWith(RoutineDefinition, data), description: body, dir }
  }

  private async loadAll<T>(
    folder: string,
    read: (id: string, dir: string) => Promise<T>
  ): Promise<Loaded<T>> {
    const result: Loaded<T> = { entries: [], errors: [] }
    for (const id of await subdirectories(join(this.root, folder))) {
      const dir = join(this.root, folder, id)
      try {
        if (!ID.test(id)) throw new Error('folder name must be a kebab-case id')
        result.entries.push(await read(id, dir))
      } catch (error) {
        result.errors.push(loadError(id, dir, error))
      }
    }
    return result
  }

  /** Stages and commits only definition files. Returns false when there was nothing to commit. */
  async commitDefinitions(message: string): Promise<boolean> {
    // `add -u` picks up edits and deletions of tracked files; only definitions are ever tracked.
    await this.gitOrThrow(['add', '-u'])
    const present: string[] = []
    for (const path of DEFINITION_PATHS) {
      if (await exists(join(this.root, path))) present.push(path)
    }
    if (present.length > 0) await this.gitOrThrow(['add', '-A', '--', ...present])
    const diff = await this.git(['diff', '--cached', '--quiet'], this.root)
    if (diff.code === 0) return false
    await this.gitOrThrow(['commit', '--quiet', '--no-verify', '-m', message])
    return true
  }

  /**
   * Sets `paused` in the frontmatter of `routines/<id>/routine.md` and commits
   * that file alone. Only the `paused` line changes; every other byte stays.
   */
  async setRoutinePaused(routineId: string, paused: boolean): Promise<void> {
    const relative = `routines/${checkId(routineId)}/routine.md`
    const path = join(this.root, relative)
    if (!(await exists(path))) throw new Error(`Unknown routine: ${routineId}`)
    const before = await readFile(path, 'utf8')
    const after = withPausedLine(before, paused)
    if (after !== before) await atomicWrite(path, after)
    await this.gitOrThrow(['add', '--', relative])
    const staged = await this.git(['diff', '--cached', '--quiet', '--', relative], this.root)
    if (staged.code === 0) return
    await this.gitOrThrow([
      'commit',
      '--quiet',
      '--no-verify',
      '-m',
      `${paused ? 'Pause' : 'Resume'} ${routineId}`,
      '--',
      relative
    ])
  }

  /**
   * Replaces one file inside `routines/<id>/` and returns its path from the
   * root. Does not commit. A script keeps its mode, so it stays executable.
   */
  async writeRoutineFile(routineId: string, file: string, text: string): Promise<string> {
    const dir = join(this.root, 'routines', checkId(routineId))
    if (!(await exists(join(dir, 'routine.md')))) throw new Error(`Unknown routine: ${routineId}`)
    const path = resolve(dir, file)
    if (!path.startsWith(dir + sep)) throw new Error(`${file} is not inside the routine folder`)
    const mode = await stat(path).then(
      (info) => info.mode,
      () => undefined
    )
    await mkdir(resolve(path, '..'), { recursive: true })
    await atomicWrite(path, text)
    if (mode !== undefined) await chmod(path, mode)
    return path.slice(this.root.length + 1)
  }

  /** Commits only these paths (from the root), so other work in progress stays out. */
  async commitFiles(paths: string[], message: string): Promise<boolean> {
    if (paths.length === 0) return false
    await this.gitOrThrow(['add', '--', ...paths])
    const staged = await this.git(['diff', '--cached', '--quiet', '--', ...paths], this.root)
    if (staged.code === 0) return false
    await this.gitOrThrow(['commit', '--quiet', '--no-verify', '-m', message, '--', ...paths])
    return true
  }

  /** The newest commit that touched the routine's folder, or undefined when there is none. */
  async routineCommit(routineId: string): Promise<string | undefined> {
    const result = await this.git(
      ['log', '-1', '--format=%H', '--', `routines/${checkId(routineId)}`],
      this.root
    )
    return result.code === 0 ? result.stdout.trim() || undefined : undefined
  }

  /** Sources and routines whose files differ from the last commit. */
  async changedDefinitions(): Promise<ChangedDefinition[]> {
    const output = await this.gitOrThrow([
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
      '--',
      'sources',
      'routines'
    ])
    const byKey = new Map<string, { kind: 'source' | 'routine'; id: string; codes: string[] }>()
    for (const line of output.split('\n')) {
      const code = line.slice(0, 2)
      const path = line.slice(3).split(' -> ').pop() ?? ''
      const match = /^"?(sources|routines)\/([^/]+)\//.exec(path)
      if (!match) continue
      const kind = match[1] === 'sources' ? 'source' : 'routine'
      const key = `${kind}/${match[2]}`
      const entry = byKey.get(key) ?? { kind, id: match[2], codes: [] }
      entry.codes.push(code)
      byKey.set(key, entry)
    }
    if (byKey.size === 0) return []
    const committed = await this.git(
      ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'sources', 'routines'],
      this.root
    )
    const inHead = new Set(
      committed.stdout
        .split('\n')
        .map((path) => /^(sources|routines)\/([^/]+)\//.exec(path))
        .flatMap((m) => (m ? [`${m[1] === 'sources' ? 'source' : 'routine'}/${m[2]}`] : []))
    )
    return [...byKey.entries()].map(([key, { kind, id, codes }]) => ({
      kind,
      id,
      state: !inHead.has(key) ? 'new' : codes.every((c) => c.includes('D')) ? 'deleted' : 'changed'
    }))
  }

  // ---------- Source data ----------

  dataPath(period: string, sourceId: string): string {
    return join(this.root, 'data', checkPeriod(period), `${checkId(sourceId)}.md`)
  }

  hasData(period: string, sourceId: string): Promise<boolean> {
    return exists(this.dataPath(period, sourceId))
  }

  async readData(period: string, sourceId: string): Promise<string | undefined> {
    const path = this.dataPath(period, sourceId)
    return (await exists(path)) ? readFile(path, 'utf8') : undefined
  }

  /** The newest `data/<period>/<sourceId>.md`, by period end. */
  async latestData(sourceId: string): Promise<SourceDataFile | undefined> {
    checkId(sourceId)
    const periods = (await subdirectories(join(this.root, 'data')))
      .filter((name) => periodEnd(name) !== undefined)
      .sort((a, b) => (periodEnd(b) ?? 0) - (periodEnd(a) ?? 0))
    for (const period of periods) {
      const content = await this.readData(period, sourceId)
      if (content !== undefined) {
        return { sourceId, period, path: this.dataPath(period, sourceId), content }
      }
    }
    return undefined
  }

  async writeData(period: string, sourceId: string, content: string): Promise<void> {
    const path = this.dataPath(period, sourceId)
    await mkdir(join(this.root, 'data', period), { recursive: true })
    await atomicWrite(path, content)
  }

  /** Deletes `data/<period>/` folders whose period ended more than 90 days ago. */
  async cleanupData(): Promise<string[]> {
    const cutoff = this.now().getTime() - DATA_KEEP_DAYS * DAY_MS
    const removed: string[] = []
    for (const period of await subdirectories(join(this.root, 'data'))) {
      const end = periodEnd(period)
      if (end !== undefined && end <= cutoff) {
        await rm(join(this.root, 'data', period), { recursive: true, force: true })
        removed.push(period)
      }
    }
    return removed
  }

  private async gitOrThrow(args: string[]): Promise<string> {
    const result = await this.git(args, this.root)
    if (result.code !== 0) {
      throw new Error(
        `git ${args.join(' ')} failed: ${result.stderr.trim() || result.stdout.trim()}`
      )
    }
    return result.stdout
  }
}

// ---------- Helpers ----------

function checkPeriod(period: string): string {
  return PeriodKey.parse(period)
}

function checkId(id: string): string {
  if (!ID.test(id)) throw new Error(`Invalid id: ${id}`)
  return id
}

/** End of a period folder, in ms, or undefined for names that are not periods. */
export function periodEnd(period: string): number | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period)
  if (day) return Date.UTC(+day[1], +day[2] - 1, +day[3]) + DAY_MS
  const week = /^(\d{4})-W(\d{2})$/.exec(period)
  if (week) {
    const jan4 = Date.UTC(+week[1], 0, 4)
    const firstMonday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS
    return firstMonday + +week[2] * 7 * DAY_MS
  }
  return undefined
}

const FRONTMATTER = /^(---\r?\n)([\s\S]*?\r?\n)?(---[ \t]*(?:\r?\n|$))/
const PAUSED_LINE = /^paused:[^\r\n]*/m

/** The file with a top-level `paused:` line set to the value, added before the closing `---` if missing. */
export function withPausedLine(text: string, paused: boolean): string {
  const match = FRONTMATTER.exec(text)
  if (!match) throw new Error('routine.md has no YAML frontmatter')
  const [whole, open, body = '', close] = match
  const line = `paused: ${paused}`
  const newline = open.endsWith('\r\n') ? '\r\n' : '\n'
  const nextBody = PAUSED_LINE.test(body)
    ? body.replace(PAUSED_LINE, line)
    : `${body}${line}${newline}`
  return `${open}${nextBody}${close}${text.slice(whole.length)}`
}

function parseWith<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error))
  return parsed.data
}

function loadError(id: string, dir: string, error: unknown): LoadError {
  return { id, dir, error: error instanceof Error ? error.message : String(error) }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function subdirectories(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

async function readRequired(dir: string, name: string): Promise<string> {
  const path = join(dir, name)
  if (!(await exists(path))) throw new Error(`missing ${name}`)
  return readFile(path, 'utf8')
}

// Write then rename, so a reader never sees a half-written file.
async function atomicWrite(path: string, content: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, content)
  await rename(temp, path)
}

/** The old routine shape for screens that still read it: only the fields that still mean something. */
function legacyRoutine(routine: PipelineRoutine): Routine {
  const { definition } = routine
  const steps: Step[] = flatSteps(definition.steps)
  const sources = [
    ...new Set(steps.flatMap((step) => (step.type === 'source' ? step.sources : [])))
  ]
  return {
    id: routine.id,
    definition: LegacyRoutineDefinition.parse({
      title: definition.title,
      description: definition.description,
      icon: definition.icon,
      schedule: definition.schedule,
      sources,
      output: 'report',
      missedRuns: definition.missedRuns,
      expires: 'never',
      model: definition.model,
      herdrWorkspace: definition.herdrWorkspace,
      herdrTab: definition.herdrTab,
      retro: definition.retro === 'monthly' ? 'weekly' : definition.retro,
      paused: definition.paused
    }),
    description: routine.description,
    planPrompt: '',
    executePrompt: '',
    learnings: '',
    dir: routine.dir
  }
}
