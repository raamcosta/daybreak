import { isMonthly, type Schedule, type Weekday } from '@shared/model'
import {
  pipelineProblems,
  type PipelineEntry,
  type RoutineDefinition,
  type Step
} from '@shared/pipeline'

/*
 * The builder form as plain data, with pure functions to change it. Inputs
 * and "show" point at steps by a key that never changes, so renaming a step
 * keeps every link to it.
 */

export type StepType = 'source' | 'agent' | 'script' | 'human'
export type ScheduleKind = 'daily' | 'workdays' | 'weekly' | 'monthly'

export const WEEKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const WORKDAYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']
/** Days of the month I can pick. */
export const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1)
export const MODELS = ['opus', 'sonnet', 'haiku']

export interface FormStep {
  key: string
  id: string
  type: StepType
  ask: string
  /** Keys of earlier steps. */
  inputs: string[]
  sources: string[]
  prompt: string
  /** The prompt file name follows the step id until I change it. */
  promptFollowsId: boolean
  model: string
  /** Comma-separated extra read tools. */
  tools: string
  write: boolean
  mode: 'headless' | 'interactive'
  browser: boolean
  run: string
  runFollowsId: boolean
}

/** One step, or two or more steps that run at the same time. */
export interface FormEntry {
  key: string
  steps: FormStep[]
}

export interface FormReport {
  key: string
  id: string
  focus: string
  /** Keys of the steps the report shows in full. */
  show: string[]
}

export interface RoutineForm {
  isNew: boolean
  id: string
  /** A new routine's id follows its title until I change it. */
  idFollowsTitle: boolean
  title: string
  description: string
  /** Empty: the default icon. A name not on the list is kept as it is. */
  icon: string
  schedule: ScheduleKind
  /** Kept while the schedule is monthly, so switching back finds them. */
  days: Weekday[]
  /** Kept while the schedule is weekly, so switching back finds them. */
  monthDays: number[]
  time: string
  model: string
  herdrWorkspace: string
  herdrTab: string
  retro: RoutineDefinition['retro']
  paused: boolean
  missedRuns: RoutineDefinition['missedRuns']
  covers: RoutineDefinition['covers']
  skipWeekends: boolean
  entries: FormEntry[]
  report: FormReport
}

let nextKey = 0
function newKey(): string {
  nextKey += 1
  return `k${nextKey}`
}

/** Lower case, dashes for spaces, and nothing a step id can't have. */
export function kebab(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+/, '')
}

export function newForm(): RoutineForm {
  return {
    isNew: true,
    id: '',
    idFollowsTitle: true,
    title: '',
    description: '',
    icon: '',
    schedule: 'workdays',
    days: [...WORKDAYS],
    monthDays: [1],
    time: '08:00',
    model: '',
    herdrWorkspace: '',
    herdrTab: '',
    retro: 'off',
    paused: false,
    missedRuns: 'latest',
    covers: 'dayBefore',
    skipWeekends: false,
    entries: [],
    report: { key: newKey(), id: 'report', focus: '', show: [] }
  }
}

export function scheduleKind(schedule: Schedule): ScheduleKind {
  if (isMonthly(schedule)) return 'monthly'
  const { days } = schedule
  const sorted = WEEKDAYS.filter((day) => days.includes(day)).join(',')
  if (sorted === WEEKDAYS.join(',')) return 'daily'
  if (sorted === WORKDAYS.join(',')) return 'workdays'
  return 'weekly'
}

export function formFromDefinition(id: string, definition: RoutineDefinition): RoutineForm {
  const keys = new Map<string, string>()
  const keyOf = (stepId: string): string => {
    const key = keys.get(stepId) ?? newKey()
    keys.set(stepId, key)
    return key
  }
  const reportStep = definition.steps.at(-1)
  const report: FormReport =
    reportStep && !('parallel' in reportStep) && reportStep.type === 'report'
      ? {
          key: keyOf(reportStep.id),
          id: reportStep.id,
          focus: reportStep.focus ?? '',
          show: reportStep.show.map(keyOf)
        }
      : { key: newKey(), id: 'report', focus: '', show: [] }
  const entries: FormEntry[] = []
  for (const entry of definition.steps) {
    const steps = 'parallel' in entry ? entry.parallel : [entry]
    const formSteps = steps.flatMap((step) =>
      step.type === 'report' ? [] : [formStep(step, keyOf)]
    )
    if (formSteps.length > 0) entries.push({ key: newKey(), steps: formSteps })
  }
  const { schedule } = definition
  return {
    isNew: false,
    id,
    idFollowsTitle: false,
    title: definition.title,
    description: definition.description,
    icon: definition.icon ?? '',
    schedule: scheduleKind(schedule),
    ...(isMonthly(schedule)
      ? { days: [...WORKDAYS], monthDays: sortedMonthDays(schedule.monthDays) }
      : { days: WEEKDAYS.filter((day) => schedule.days.includes(day)), monthDays: [1] }),
    time: definition.schedule.time,
    model: definition.model ?? '',
    herdrWorkspace: definition.herdrWorkspace ?? '',
    herdrTab: definition.herdrTab ?? '',
    retro: definition.retro,
    paused: definition.paused,
    missedRuns: definition.missedRuns,
    covers: definition.covers,
    skipWeekends: definition.skipWeekends,
    entries,
    report
  }
}

function formStep(
  step: Exclude<Step, { type: 'report' }>,
  keyOf: (id: string) => string
): FormStep {
  const base = emptyStep(step.type, step.id)
  return {
    ...base,
    key: keyOf(step.id),
    ask: step.ask ?? '',
    inputs: step.inputs.map(keyOf),
    ...(step.type === 'source' ? { sources: step.sources } : {}),
    ...(step.type === 'agent'
      ? {
          prompt: step.prompt,
          promptFollowsId: step.prompt === `${step.id}.md`,
          model: step.model ?? '',
          tools: step.tools.join(', '),
          write: step.write,
          mode: step.mode,
          browser: step.browser === 'chrome'
        }
      : {}),
    ...(step.type === 'script'
      ? { run: step.run, runFollowsId: step.run === `${step.id}.sh`, write: step.write }
      : {})
  } satisfies FormStep
}

function emptyStep(type: StepType, id: string): FormStep {
  return {
    key: newKey(),
    id,
    type,
    ask: '',
    inputs: [],
    sources: [],
    prompt: `${id}.md`,
    promptFollowsId: true,
    model: '',
    tools: '',
    write: false,
    mode: 'headless',
    browser: false,
    run: `${id}.sh`,
    runFollowsId: true
  }
}

// ---------- Changes ----------

export function allSteps(form: RoutineForm): FormStep[] {
  return form.entries.flatMap((entry) => entry.steps)
}

/** The steps of the entries before this one: the ones a step may read. */
export function earlierSteps(form: RoutineForm, entryKey: string): FormStep[] {
  const index = form.entries.findIndex((entry) => entry.key === entryKey)
  return form.entries.slice(0, index === -1 ? form.entries.length : index).flatMap((e) => e.steps)
}

const ID_BASE: Record<StepType, string> = {
  source: 'data',
  agent: 'agent',
  script: 'script',
  human: 'approve'
}

function uniqueId(form: RoutineForm, base: string): string {
  const taken = new Set([...allSteps(form).map((s) => s.id), form.report.id])
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

/** The kinds of step I can add, in the order the buttons show them. */
export const ADD: { type: StepType; label: string }[] = [
  { type: 'source', label: 'Source' },
  { type: 'agent', label: 'Agent' },
  { type: 'script', label: 'Script' },
  { type: 'human', label: 'Approve gate' }
]

/**
 * Adds a step at entry `at`, or before the report. It reads the step (or
 * group) before it. The steps after it keep their inputs: they may not need
 * the new step's output.
 */
export function addStep(
  form: RoutineForm,
  type: StepType,
  at: number = form.entries.length
): RoutineForm {
  const step = emptyStep(type, uniqueId(form, ID_BASE[type]))
  step.inputs = form.entries[at - 1]?.steps.map((s) => s.key) ?? []
  const entries = [...form.entries]
  entries.splice(at, 0, { key: newKey(), steps: [step] })
  return { ...form, entries }
}

export function updateStep(form: RoutineForm, key: string, patch: Partial<FormStep>): RoutineForm {
  return mapSteps(form, (step) => {
    if (step.key !== key) return step
    const next = { ...step, ...patch }
    if (patch.prompt !== undefined) next.promptFollowsId = false
    if (patch.run !== undefined) next.runFollowsId = false
    if (patch.id !== undefined) {
      if (next.promptFollowsId) next.prompt = `${patch.id}.md`
      if (next.runFollowsId) next.run = `${patch.id}.sh`
    }
    return next
  })
}

export function removeStep(form: RoutineForm, key: string): RoutineForm {
  const entries = form.entries
    .map((entry) => ({ ...entry, steps: entry.steps.filter((s) => s.key !== key) }))
    .filter((entry) => entry.steps.length > 0)
  return prune({ ...form, entries })
}

/** Moves a whole entry (a step or a group) one place up or down. */
export function moveEntry(form: RoutineForm, entryKey: string, by: -1 | 1): RoutineForm {
  const index = form.entries.findIndex((entry) => entry.key === entryKey)
  const target = index + by
  if (index === -1 || target < 0 || target >= form.entries.length) return form
  const entries = [...form.entries]
  ;[entries[index], entries[target]] = [entries[target], entries[index]]
  return prune({ ...form, entries })
}

/** Moves a step one place up or down inside its group. */
export function moveInGroup(form: RoutineForm, key: string, by: -1 | 1): RoutineForm {
  return {
    ...form,
    entries: form.entries.map((entry) => {
      const index = entry.steps.findIndex((s) => s.key === key)
      const target = index + by
      if (index === -1 || target < 0 || target >= entry.steps.length) return entry
      const steps = [...entry.steps]
      ;[steps[index], steps[target]] = [steps[target], steps[index]]
      return { ...entry, steps }
    })
  }
}

/** Human steps wait for me, so they can't run at the same time as others. */
export function canGroup(entry: FormEntry): boolean {
  return entry.steps.every((step) => step.type !== 'human')
}

/** Joins an entry with the next one, so their steps run at the same time. */
export function joinWithNext(form: RoutineForm, entryKey: string): RoutineForm {
  const index = form.entries.findIndex((entry) => entry.key === entryKey)
  const next = form.entries[index + 1]
  if (index === -1 || !next || !canGroup(form.entries[index]) || !canGroup(next)) return form
  const joined = {
    key: form.entries[index].key,
    steps: [...form.entries[index].steps, ...next.steps]
  }
  const before = form.entries.slice(0, index).flatMap((e) => e.steps.map((s) => s.key))
  const inGroup = new Set(joined.steps.map((s) => s.key))
  // A step can't read a step of its own group, so it reads what the group reads instead.
  joined.steps = joined.steps.map((step) => {
    if (!step.inputs.some((input) => inGroup.has(input))) return step
    const kept = step.inputs.filter((input) => !inGroup.has(input))
    const fallback = form.entries[index - 1]?.steps.map((s) => s.key) ?? []
    return { ...step, inputs: kept.length > 0 ? kept : fallback.filter((k) => before.includes(k)) }
  })
  const entries = [...form.entries.slice(0, index), joined, ...form.entries.slice(index + 2)]
  return prune({ ...form, entries })
}

/** Splits a group back into single steps, in the same order. */
export function splitGroup(form: RoutineForm, entryKey: string): RoutineForm {
  return {
    ...form,
    entries: form.entries.flatMap((entry) =>
      entry.key === entryKey && entry.steps.length > 1
        ? entry.steps.map((step, index) => ({
            key: index === 0 ? entry.key : newKey(),
            steps: [step]
          }))
        : [entry]
    )
  }
}

export function updateReport(form: RoutineForm, patch: Partial<FormReport>): RoutineForm {
  return { ...form, report: { ...form.report, ...patch } }
}

/** Drops inputs and "show" links to steps that are gone or no longer earlier. */
function prune(form: RoutineForm): RoutineForm {
  const seen = new Set<string>()
  const entries = form.entries.map((entry) => {
    const steps = entry.steps.map((step) => ({
      ...step,
      inputs: step.inputs.filter((input) => seen.has(input))
    }))
    for (const step of entry.steps) seen.add(step.key)
    return { ...entry, steps }
  })
  return {
    ...form,
    entries,
    report: { ...form.report, show: form.report.show.filter((k) => seen.has(k)) }
  }
}

function mapSteps(form: RoutineForm, update: (step: FormStep) => FormStep): RoutineForm {
  return {
    ...form,
    entries: form.entries.map((entry) => ({ ...entry, steps: entry.steps.map(update) }))
  }
}

// ---------- Output ----------

export function scheduleDays(form: RoutineForm): Weekday[] {
  if (form.schedule === 'daily') return [...WEEKDAYS]
  if (form.schedule === 'workdays') return [...WORKDAYS]
  return WEEKDAYS.filter((day) => form.days.includes(day))
}

export function formSchedule(form: RoutineForm): Schedule {
  return form.schedule === 'monthly'
    ? { monthDays: sortedMonthDays(form.monthDays), time: form.time }
    : { days: scheduleDays(form), time: form.time }
}

function sortedMonthDays(days: number[]): number[] {
  return [...new Set(days)].sort((a, b) => a - b)
}

export function toDefinition(form: RoutineForm): RoutineDefinition {
  const ordered = allSteps(form)
  // In step order, so routine.md doesn't change with the order I ticked the boxes.
  const ids = (keys: string[]): string[] =>
    ordered.filter((step) => keys.includes(step.key)).map((step) => step.id)
  const optional = (text: string): string | undefined => text.trim() || undefined
  const step = (s: FormStep): Step => {
    const base = { id: s.id, ask: optional(s.ask), inputs: ids(s.inputs) }
    switch (s.type) {
      case 'source':
        return { ...base, type: 'source', sources: s.sources }
      case 'agent':
        return {
          ...base,
          type: 'agent',
          prompt: s.prompt.trim(),
          model: optional(s.model),
          tools: s.write ? [] : splitList(s.tools),
          write: s.write,
          mode: s.mode,
          browser: s.mode === 'interactive' && s.browser ? 'chrome' : undefined
        }
      case 'script':
        return { ...base, type: 'script', run: s.run.trim(), write: s.write }
      case 'human':
        return { ...base, type: 'human', kind: 'approve' }
    }
  }
  const entries = form.entries.map((entry): PipelineEntry => {
    if (entry.steps.length === 1) return step(entry.steps[0])
    return {
      parallel: entry.steps.map(step) as Extract<PipelineEntry, { parallel: unknown }>['parallel']
    }
  })
  return {
    title: form.title.trim(),
    description: form.description.trim(),
    icon: optional(form.icon),
    schedule: formSchedule(form),
    missedRuns: form.missedRuns,
    covers: form.covers,
    skipWeekends: form.skipWeekends,
    model: optional(form.model),
    herdrWorkspace: optional(form.herdrWorkspace),
    herdrTab: optional(form.herdrTab),
    retro: form.retro,
    paused: form.paused,
    steps: [
      ...entries,
      {
        id: form.report.id,
        type: 'report',
        inputs: [],
        show: ids(form.report.show),
        focus: optional(form.report.focus)
      }
    ]
  }
}

function splitList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

/** What must be fixed before the form can be saved, in plain words. */
export function formProblems(form: RoutineForm): string[] {
  const problems: string[] = []
  if (!form.title.trim()) problems.push('Give the routine a title.')
  if (!form.description.trim()) problems.push('Say in one line what the routine does.')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(form.id)) {
    problems.push('The routine id must be kebab-case, e.g. "morning-standup".')
  }
  if (form.schedule === 'monthly') {
    if (form.monthDays.length === 0) problems.push('Pick at least one day of the month.')
  } else if (scheduleDays(form).length === 0) {
    problems.push('Pick at least one day.')
  }
  if (!/^\d{2}:\d{2}$/.test(form.time)) problems.push('Pick a time.')
  for (const step of allSteps(form)) {
    const name = step.id ? `Step "${step.id}"` : 'A step'
    if (!/^[a-z0-9][a-z0-9-]*$/.test(step.id)) problems.push(`${name} needs a short name.`)
    if (step.type === 'source' && step.sources.length === 0) {
      problems.push(`${name} must read at least one source.`)
    }
    if (step.type === 'agent' && !step.prompt.trim()) problems.push(`${name} needs a prompt file.`)
    if (step.type === 'script' && !step.run.trim()) problems.push(`${name} needs a script file.`)
  }
  return [...problems, ...pipelineProblems(toDefinition(form).steps)]
}

/** Adds or removes one value of a check box list. */
export function toggle<T>(list: T[], value: T, on: boolean): T[] {
  return on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value)
}
