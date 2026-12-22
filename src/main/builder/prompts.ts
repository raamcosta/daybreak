import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BuildTask, BuilderTarget, ValidationProblem } from '@shared/builder'
import { ENTRY_ICONS } from '@shared/icons'
import { RETRO_GUIDE, type RetroRunInfo } from '../pipeline'

export interface BuilderPaths {
  /** `resources/builder/builder.md`. */
  systemPrompt: string
}

/** Dev: files in the repo. Packaged: copied into Resources by electron-builder `extraResources`. */
export function builderPaths(app: {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
}): BuilderPaths {
  return app.isPackaged
    ? {
        systemPrompt: join(app.resourcesPath, 'builder', 'builder.md')
      }
    : {
        systemPrompt: join(app.appPath, 'resources', 'builder', 'builder.md')
      }
}

export async function loadSystemPrompt(paths: BuilderPaths, routinesRoot: string): Promise<string> {
  const template = await readFile(paths.systemPrompt, 'utf8')
  return template
    .replaceAll('{{ROUTINES_ROOT}}', routinesRoot)
    .replaceAll('{{ICONS}}', ENTRY_ICONS.map((name) => `\`${name}\``).join(', '))
}

/** The file the form writes, from the routines folder. */
export function definitionPath(target: BuilderTarget): string {
  return target.kind === 'routine'
    ? `routines/${target.id}/routine.md`
    : `sources/${target.id}/source.md`
}

/**
 * The first message of a chat that a form opened: the routine or source as I
 * filled it in, and what to build. With no tasks, I asked for the chat myself.
 */
export function buildMessage(options: {
  target: BuilderTarget
  title: string
  /** The file the form wrote. */
  text: string
  tasks: BuildTask[]
}): string {
  const { target, title, text, tasks } = options
  const path = definitionPath(target)
  const head = `I saved the ${target.kind} \`${target.id}\` ("${title}") with the form. Read CATALOG.md first. Its \`${path}\` is below.`
  const work =
    tasks.length > 0
      ? `What to build:\n\n${taskList(tasks)}\n\nAsk me what is unclear, propose improvements, then write the files.`
      : `Nothing is missing. Look at the ${target.kind} with me and propose improvements.`
  return [head, work, `### ${path}\n\n${fenced(text)}`].join('\n\n')
}

/** My message as the chat shows it: the work, without the file the builder reads anyway. */
export function buildShown(target: BuilderTarget, tasks: BuildTask[]): string {
  if (tasks.length === 0) return `Look at the ${target.kind} ${target.id} with me.`
  return `Build the ${target.kind} ${target.id}:\n${taskList(tasks)}`
}

/**
 * The first message of a retro that I started myself. Unlike the retro step,
 * I am in the chat, so it asks before it writes, and it may change routine.md.
 */
export function retroMessage(options: {
  routineId: string
  title: string
  runs: RetroRunInfo[]
}): string {
  const { routineId, title, runs } = options
  const list = runs.map((run) => `- ${run.forDate} (${run.state}): \`${run.dir}\``).join('\n')
  return `Let's do a retro of my routine \`${routineId}\` ("${title}"). Read CATALOG.md and \`routines/${routineId}/routine.md\` first, then the runs below. Learn from them, so the next runs do more of what I want with less fixing by me.

## The runs

${list}

${RETRO_GUIDE}

## How we work

Start with what you found: a few short bullets, each with its evidence (the run's date and what happened). Then propose changes to the routine's prompts, scripts or steps, and ask me which ones I want. You may change \`routine.md\` too, e.g. to add a step or a column. Do not write any file until I agree. Only read the run folders; never change them.`
}

/** My retro message as the chat shows it: which runs, not the whole guide. */
export function retroShown(routineId: string, runs: RetroRunInfo[]): string {
  const dates = [...new Set(runs.map((run) => run.forDate))].sort()
  const span = dates.length === 1 ? dates[0] : `${dates[0]} to ${dates[dates.length - 1]}`
  const count = runs.length === 1 ? '1 run' : `${runs.length} runs`
  return `Retro of the routine ${routineId}: ${count} (${span}).`
}

/** Told to an open chat when I submit the form again. */
export function formNote(target: BuilderTarget, tasks: BuildTask[], text: string): string {
  const work = tasks.length > 0 ? `What to build now:\n${taskList(tasks)}` : 'Nothing new to build.'
  const file = target.kind === 'routine' ? 'routine.md' : 'source.md'
  return `${formNoteStart(target)} ${work}\nIts ${file} is now:\n${fenced(text)}]`
}

export function isFormNote(note: string, target: BuilderTarget): boolean {
  return note.startsWith(formNoteStart(target))
}

function formNoteStart(target: BuilderTarget): string {
  return `[Daybreak: I changed the ${target.kind} \`${target.id}\` in the form.`
}

export function validationNote(problems: ValidationProblem[]): string {
  const rows = problems.map((p) => `- ${p.kind} \`${p.id}\`: ${p.message}`)
  return `[Daybreak: the files you wrote have problems. Fix them:\n${rows.join('\n')}]`
}

export function savedNote(message: string): string {
  return `[Daybreak: I pressed Save. The files are committed as "${message}".]`
}

function taskList(tasks: BuildTask[]): string {
  return tasks.map((t) => `- ${t.text}`).join('\n')
}

function fenced(text: string, lang = 'markdown'): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  return `${fence}${lang}\n${text.trim()}\n${fence}`
}
