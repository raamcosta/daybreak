import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DefinitionChange, ValidationProblem } from '@shared/builder'
import { flatSteps } from '@shared/pipeline'
import { parseFrontmatter } from '../routines/frontmatter'
import { exists, readRoutines, readSources, stepFiles } from './definitions'

/**
 * Checks the sources and routines that changed: the frontmatter schemas, plus
 * the rules between files that a schema can't see.
 */
export async function validateDefinitions(
  root: string,
  changes: DefinitionChange[]
): Promise<ValidationProblem[]> {
  const live = changes.filter((c) => c.state !== 'deleted')
  const touched = (kind: DefinitionChange['kind'], id: string): boolean =>
    live.some((c) => c.kind === kind && c.id === id)
  const deletedSources = changes
    .filter((c) => c.kind === 'source' && c.state === 'deleted')
    .map((c) => c.id)

  const [sources, routines] = await Promise.all([readSources(root), readRoutines(root)])
  const problems: ValidationProblem[] = []
  const add = (kind: DefinitionChange['kind'], id: string, message: string): void => {
    problems.push({ kind, id, message })
  }

  for (const error of sources.errors) {
    if (touched('source', error.id)) add('source', error.id, error.error)
  }
  for (const error of routines.errors) {
    if (touched('routine', error.id)) add('routine', error.id, error.error)
  }

  for (const source of sources.entries) {
    if (!touched('source', source.id)) continue
    if (source.definition.kind === 'script' && !(await exists(join(source.dir, 'run.sh')))) {
      add('source', source.id, 'kind is script, but run.sh is missing')
    }
    if (source.definition.kind === 'prompt') {
      const { body } = parseFrontmatter(await readFile(join(source.dir, 'source.md'), 'utf8'))
      if (body === '') add('source', source.id, 'the prompt (the body of source.md) is empty')
    }
  }

  const sourceIds = new Set(sources.entries.map((s) => s.id))
  for (const routine of routines.entries) {
    const steps = flatSteps(routine.definition.steps)
    const readsDeleted = steps.some(
      (s) => s.type === 'source' && s.sources.some((id) => deletedSources.includes(id))
    )
    if (!touched('routine', routine.id) && !readsDeleted) continue
    for (const step of steps) {
      if (step.type !== 'source') continue
      for (const id of step.sources) {
        if (!sourceIds.has(id)) {
          add('routine', routine.id, `step ${step.id} reads an unknown source: ${id}`)
        }
      }
    }
    for (const { step, file } of stepFiles(routine.definition)) {
      const problem = await fileProblem(join(routine.dir, file), step.type === 'script')
      if (problem) add('routine', routine.id, `step ${step.id}: ${file} ${problem}`)
    }
  }
  return problems
}

async function fileProblem(path: string, script: boolean): Promise<string | undefined> {
  let text: string
  try {
    if (!(await stat(path)).isFile()) return 'is not a file'
    text = await readFile(path, 'utf8')
  } catch {
    return 'is missing'
  }
  if (text.trim() === '') return 'is empty'
  // The engine runs a script as a program, so the kernel needs the shebang to pick the interpreter.
  if (script && !text.startsWith('#!')) return 'must start with a shebang line, e.g. #!/bin/sh'
  return undefined
}
