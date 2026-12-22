import type { BuildTask } from '@shared/builder'
import {
  flatSteps,
  type RoutineDefinition,
  type SourceDefinition,
  type Step
} from '@shared/pipeline'

/**
 * What the builder chat must make after the form is saved: steps that are new
 * or whose Ask text changed since the last commit, prompt or script files that
 * are missing, and steps that read a source step whose list of sources
 * changed. The report step is the app's own, and a source step only picks
 * sources that already exist, so neither needs building itself.
 */
export function buildTasks(
  before: RoutineDefinition | undefined,
  after: RoutineDefinition,
  missingFiles: ReadonlySet<string>
): BuildTask[] {
  const old = new Map(before ? flatSteps(before.steps).map((s) => [s.id, s]) : [])
  const tasks: BuildTask[] = []
  for (const step of flatSteps(after.steps)) {
    if (step.type === 'report' || step.type === 'source') continue
    const previous = old.get(step.id)
    const file = fileOf(step)
    const missing = file !== undefined && missingFiles.has(file)
    if (!previous || previous.type !== step.type) {
      tasks.push({ stepId: step.id, reason: 'new', file, text: newText(step, file) })
    } else if (askOf(previous) !== askOf(step)) {
      tasks.push({ stepId: step.id, reason: 'ask-changed', file, text: changedText(step, file) })
    } else if (missing && file) {
      tasks.push({ stepId: step.id, reason: 'file-missing', file, text: missingText(step, file) })
    }
  }
  return [...tasks, ...readerTasks(old, after, tasks)]
}

/**
 * A step that reads a source step was written for the sources it had, so it
 * must learn about a source that was added or removed. A new reader is
 * written from scratch anyway.
 */
function readerTasks(
  old: Map<string, Step>,
  after: RoutineDefinition,
  tasks: BuildTask[]
): BuildTask[] {
  const fresh = new Set(tasks.filter((t) => t.reason === 'new').map((t) => t.stepId))
  const steps = flatSteps(after.steps)
  const result: BuildTask[] = []
  for (const source of steps) {
    if (source.type !== 'source') continue
    const previous = old.get(source.id)
    const before = previous?.type === 'source' ? previous.sources : []
    const added = source.sources.filter((id) => !before.includes(id))
    const removed = before.filter((id) => !source.sources.includes(id))
    if (added.length === 0 && removed.length === 0) continue
    for (const reader of steps) {
      if (reader.type !== 'agent' && reader.type !== 'script') continue
      if (!reader.inputs.includes(source.id) || fresh.has(reader.id)) continue
      const file = fileOf(reader) ?? ''
      result.push({
        stepId: reader.id,
        reason: 'sources-changed',
        file,
        text: sourcesChangedText(reader.id, source.id, file, added, removed)
      })
    }
  }
  return result
}

function sourcesChangedText(
  readerId: string,
  sourceStepId: string,
  file: string,
  added: string[],
  removed: string[]
): string {
  const what = [
    added.length > 0 ? `now also has ${names(added)}` : '',
    removed.length > 0 ? `no longer has ${names(removed)}` : ''
  ]
    .filter(Boolean)
    .join(' and ')
  const action =
    removed.length === 0
      ? `update \`${file}\` to use ${added.length === 1 ? 'it' : 'them'}`
      : added.length === 0
        ? `remove what uses ${removed.length === 1 ? 'it' : 'them'} from \`${file}\``
        : `update \`${file}\` to use the new sources and remove what uses the old ones`
  return `Step \`${readerId}\` reads \`${sourceStepId}\`, which ${what}: ${action}.`
}

function names(ids: string[]): string {
  const quoted = ids.map((id) => `\`${id}\``)
  return quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`
}

function fileOf(step: Step): string | undefined {
  return step.type === 'agent' ? step.prompt : step.type === 'script' ? step.run : undefined
}

function askOf(step: Step): string {
  return step.ask?.trim() ?? ''
}

function fromAsk(step: Step): string {
  return askOf(step) ? 'from its Ask text' : 'but its Ask text is empty, so ask me what it is for'
}

function newText(step: Step, file: string | undefined): string {
  const id = `Step \`${step.id}\``
  switch (step.type) {
    case 'agent':
      return `${id} is new: write the prompt \`${file}\` ${fromAsk(step)}.`
    case 'script':
      return `${id} is new: write the script \`${file}\` ${fromAsk(step)}.`
    case 'human':
      return `${id} is a new approve gate: make sure the step before it writes \`things.json\`.`
    case 'source':
    case 'report':
      return `${id} is new.`
  }
}

function changedText(step: Step, file: string | undefined): string {
  const id = `Step \`${step.id}\``
  return file
    ? `${id} has a new Ask text: update \`${file}\` to match it.`
    : `${id} has a new Ask text: check that the steps around it still fit it.`
}

function missingText(step: Step, file: string): string {
  return `Step \`${step.id}\` names \`${file}\`, which is missing: write it ${fromAsk(step)}.`
}

/**
 * What the builder chat must make for a source after the form is saved: the
 * prompt (the body of source.md) or run.sh, when the source is new, its Ask
 * or kind changed since the last commit, or that file is missing or empty.
 */
export function sourceTasks(
  sourceId: string,
  before: SourceDefinition | undefined,
  after: SourceDefinition,
  /** The prompt (kind prompt) or run.sh (kind script) is missing or empty. */
  fileMissing: boolean
): BuildTask[] {
  const id = `Source \`${sourceId}\``
  const script = after.kind === 'script'
  const file = script ? 'run.sh' : 'source.md'
  const what = script ? 'write `run.sh`' : 'write its prompt in the body of `source.md`'
  const from =
    (after.ask?.trim() ?? '')
      ? 'from its Ask text'
      : 'but its Ask text is empty, so ask me what data it should collect'
  const task = (reason: BuildTask['reason'], text: string): BuildTask[] => [{ reason, file, text }]
  if (!before) return task('new', `${id} is new: ${what} ${from}.`)
  if (before.kind !== after.kind) {
    return task('kind-changed', `${id} is now a ${after.kind} source: ${what} ${from}.`)
  }
  if ((before.ask?.trim() ?? '') !== (after.ask?.trim() ?? '')) {
    return task(
      'ask-changed',
      `${id} has a new Ask text: update ${script ? '`run.sh`' : 'its prompt in `source.md`'} to match it.`
    )
  }
  if (fileMissing) {
    return task(
      'file-missing',
      script
        ? `${id} has no \`run.sh\`, or it is empty: write it ${from}.`
        : `${id} has no prompt in \`source.md\`: write it ${from}.`
    )
  }
  return []
}
