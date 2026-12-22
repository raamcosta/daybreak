import { createHash } from 'node:crypto'
import { access, chmod, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Document, Scalar, isScalar, visit } from 'yaml'
import type { z } from 'zod'
import type { BuilderDefinitions, RoutineEntry, SourceEntry } from '@shared/builder'
import type { LoadError, Loaded } from '@shared/model'
import {
  RoutineDefinition,
  SourceDefinition,
  flatSteps,
  isParallel,
  type PipelineEntry,
  type Step
} from '@shared/pipeline'
import { parseFrontmatter } from '../routines/frontmatter'
import { runGit, type GitRunner } from '../routines/git'

const ID = /^[a-z0-9][a-z0-9-]*$/
export const ROUTINE_FILE = 'routine.md'
export const SOURCE_FILE = 'source.md'
export const SOURCE_SCRIPT = 'run.sh'

/*
 * The builder reads and writes routines with the pipeline schema itself, so the
 * form works while the rest of main still loads the old routine format.
 */

export async function readDefinitions(root: string): Promise<Omit<BuilderDefinitions, 'unsaved'>> {
  const [routines, sources] = await Promise.all([readRoutines(root), readSources(root)])
  return { routines, sources }
}

export function readRoutines(root: string): Promise<Loaded<RoutineEntry>> {
  return loadAll(join(root, 'routines'), async (id, dir) => {
    const text = await readFile(join(dir, ROUTINE_FILE), 'utf8')
    const { data } = parseFrontmatter(text)
    return { id, definition: parseWith(RoutineDefinition, data), dir, hash: textHash(text) }
  })
}

export function readSources(root: string): Promise<Loaded<SourceEntry>> {
  return loadAll(join(root, 'sources'), async (id, dir) => {
    const text = await readFile(join(dir, SOURCE_FILE), 'utf8')
    const { data } = parseFrontmatter(text)
    return { id, definition: parseWith(SourceDefinition, data), dir, hash: textHash(text) }
  })
}

export function textHash(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

/** The hash of a routine's or source's file, or undefined when there is none. */
export async function definitionFileHash(
  root: string,
  kind: 'routine' | 'source',
  id: string
): Promise<string | undefined> {
  const path =
    kind === 'routine'
      ? join(root, 'routines', id, ROUTINE_FILE)
      : join(root, 'sources', id, SOURCE_FILE)
  try {
    return textHash(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** The routine as it is in the last commit, or undefined when it is new or in the old format. */
export async function committedRoutine(
  root: string,
  routineId: string,
  git: GitRunner = runGit
): Promise<RoutineDefinition | undefined> {
  const result = await git(['show', `HEAD:routines/${routineId}/${ROUTINE_FILE}`], root)
  if (result.code !== 0) return undefined
  try {
    const parsed = RoutineDefinition.safeParse(parseFrontmatter(result.stdout).data)
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** The source as it is in the last commit, or undefined when it is new or can't be read. */
export async function committedSource(
  root: string,
  sourceId: string,
  git: GitRunner = runGit
): Promise<SourceDefinition | undefined> {
  const result = await git(['show', `HEAD:sources/${sourceId}/${SOURCE_FILE}`], root)
  if (result.code !== 0) return undefined
  try {
    const parsed = SourceDefinition.safeParse(parseFrontmatter(result.stdout).data)
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** The prompt of a source: the body of its source.md, or '' when there is no file. */
export async function sourceBody(root: string, sourceId: string): Promise<string> {
  let text: string
  try {
    text = await readFile(join(root, 'sources', sourceId, SOURCE_FILE), 'utf8')
  } catch {
    return ''
  }
  try {
    return parseFrontmatter(text).body
  } catch {
    // Broken frontmatter: the form writes it again, but a prompt I typed must not get lost.
    return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim()
  }
}

/** Writes `sources/<id>/source.md`: the definition as frontmatter, and the prompt as body. Answers its hash. */
export async function writeSource(
  root: string,
  sourceId: string,
  definition: SourceDefinition,
  body: string
): Promise<string> {
  const dir = join(root, 'sources', sourceId)
  await mkdir(dir, { recursive: true })
  const path = join(dir, SOURCE_FILE)
  const temp = `${path}.${process.pid}.tmp`
  const text = sourceMarkdown(definition, body)
  await writeFile(temp, text)
  await rename(temp, path)
  return textHash(text)
}

export function sourceMarkdown(definition: SourceDefinition, body: string): string {
  const frontmatter = {
    title: definition.title,
    description: definition.description,
    ...(definition.icon ? { icon: definition.icon } : {}),
    reuse: definition.reuse,
    kind: definition.kind,
    ...(definition.model ? { model: definition.model } : {}),
    tools: definition.tools,
    ...(definition.ask?.trim() ? { ask: definition.ask.trim() } : {})
  }
  const doc = new Document(frontmatter)
  visit(doc, {
    Seq(_, node) {
      if (node.items.every((item) => isScalar(item))) node.flow = true
    }
  })
  const text = body.trim()
  return `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}---\n${text ? `${text}\n` : ''}`
}

/** Writes `routines/<id>/routine.md`: the definition as frontmatter, the description as body. */
export async function writeRoutine(
  root: string,
  routineId: string,
  definition: RoutineDefinition
): Promise<string> {
  const dir = join(root, 'routines', routineId)
  await mkdir(dir, { recursive: true })
  const path = join(dir, ROUTINE_FILE)
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, routineMarkdown(definition))
  await rename(temp, path)
  return path
}

export function routineMarkdown(definition: RoutineDefinition): string {
  const frontmatter = {
    title: definition.title,
    description: definition.description,
    icon: definition.icon,
    schedule: definition.schedule,
    missedRuns: definition.missedRuns,
    covers: definition.covers,
    skipWeekends: definition.skipWeekends,
    model: definition.model,
    herdrWorkspace: definition.herdrWorkspace,
    herdrTab: definition.herdrTab,
    retro: definition.retro,
    paused: definition.paused,
    steps: definition.steps.map(compactEntry)
  }
  const doc = new Document(frontmatter)
  // Short lists of ids read best on one line, and a quoted time can't be read as a number.
  visit(doc, {
    Seq(_, node) {
      if (node.items.every((item) => isScalar(item))) node.flow = true
    }
  })
  const time = doc.getIn(['schedule', 'time'], true)
  if (time instanceof Scalar) time.type = Scalar.QUOTE_SINGLE
  return `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}---\n${definition.description.trim()}\n`
}

// Defaults are left out so routine.md stays short enough to read by eye.
function compactEntry(entry: PipelineEntry): unknown {
  return isParallel(entry) ? { parallel: entry.parallel.map(compactStep) } : compactStep(entry)
}

function compactStep(step: Step): Record<string, unknown> {
  const base = { id: step.id, type: step.type }
  const inputs = step.inputs.length > 0 ? { inputs: step.inputs } : {}
  const ask = step.ask?.trim() ? { ask: step.ask.trim() } : {}
  switch (step.type) {
    case 'source':
      return { ...base, sources: step.sources, ...inputs, ...ask }
    case 'agent':
      return {
        ...base,
        prompt: step.prompt,
        ...(step.model ? { model: step.model } : {}),
        ...(step.tools.length > 0 ? { tools: step.tools } : {}),
        ...(step.write ? { write: true } : {}),
        ...(step.mode !== 'headless' ? { mode: step.mode } : {}),
        ...(step.browser ? { browser: step.browser } : {}),
        ...inputs,
        ...ask
      }
    case 'script':
      return { ...base, run: step.run, ...(step.write ? { write: true } : {}), ...inputs, ...ask }
    case 'human':
      return { ...base, kind: step.kind, ...inputs, ...ask }
    case 'report':
      return {
        ...base,
        ...(step.show.length > 0 ? { show: step.show } : {}),
        ...(step.focus?.trim() ? { focus: step.focus.trim() } : {}),
        ...inputs,
        ...ask
      }
  }
}

/** The prompt and script files the steps name, relative to the routine folder. */
export function stepFiles(definition: RoutineDefinition): { step: Step; file: string }[] {
  const files: { step: Step; file: string }[] = []
  for (const step of flatSteps(definition.steps)) {
    if (step.type === 'agent') files.push({ step, file: step.prompt })
    if (step.type === 'script') files.push({ step, file: step.run })
  }
  return files
}

/** Script steps must be executable, and the builder chat has no way to chmod. */
export async function makeScriptsExecutable(
  dir: string,
  definition: RoutineDefinition
): Promise<void> {
  for (const step of flatSteps(definition.steps)) {
    if (step.type !== 'script') continue
    const path = join(dir, step.run)
    try {
      const { mode } = await stat(path)
      if ((mode & 0o111) === 0) await chmod(path, mode | 0o755)
    } catch {
      // a missing script is reported by the checks
    }
  }
}

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function loadAll<T>(
  folder: string,
  read: (id: string, dir: string) => Promise<T>
): Promise<Loaded<T>> {
  const result: Loaded<T> = { entries: [], errors: [] }
  let ids: string[]
  try {
    ids = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return result
  }
  for (const id of ids) {
    const dir = join(folder, id)
    try {
      if (!ID.test(id)) throw new Error('folder name must be a kebab-case id')
      result.entries.push(await read(id, dir))
    } catch (error) {
      result.errors.push(loadError(id, dir, error))
    }
  }
  return result
}

function loadError(id: string, dir: string, error: unknown): LoadError {
  return { id, dir, error: error instanceof Error ? error.message : String(error) }
}

function parseWith<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data)
  if (parsed.success) return parsed.data
  throw new Error(
    parsed.error.issues
      .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ` : '') + issue.message)
      .join('; ')
  )
}
