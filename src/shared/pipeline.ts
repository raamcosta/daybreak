import { z } from 'zod'
import { Block, EntryIcon, Schedule } from './model'

/**
 * The pipeline model: a routine is an ordered list of steps, and each run
 * goes through them. This is the contract between the engine, the Today
 * screen and the builder. See docs/design.md ("Pipelines").
 */

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'expected kebab-case id')
/** A file inside the routine folder, e.g. `analyse.md` or `steps/check.py`. */
const RoutineFile = z
  .string()
  .regex(/^(?!\/)(?!.*(^|\/)\.\.(\/|$)).+$/, 'expected a path inside the routine folder')

/** Ids the app uses for the steps it adds itself. A routine can't use them. */
export const RETRO_STEP_ID = 'retro'
export const RETRO_APPROVE_STEP_ID = 'retro-approve'
const RESERVED_IDS = [RETRO_STEP_ID, RETRO_APPROVE_STEP_ID]

// ---------- Steps (the `steps:` list in routine.md) ----------

const StepBase = z.object({
  id: Id,
  /** What I want from this step, in my words, from the builder form. */
  ask: z.string().optional(),
  /** Earlier steps whose output this step gets. */
  inputs: z.array(Id).default([])
})

export const SourceStep = StepBase.extend({
  type: z.literal('source'),
  sources: z.array(Id).min(1)
})
export type SourceStep = z.infer<typeof SourceStep>

export const AgentStep = StepBase.extend({
  type: z.literal('agent'),
  /** The prompt file in the routine folder. */
  prompt: RoutineFile,
  /** Unset: the routine's model. */
  model: z.string().optional(),
  /** Extra read tools, e.g. MCP tools that only read. Read-only steps only. */
  tools: z.array(z.string()).default([]),
  /** "Can write". Off: the guard allows only reading. On: the most permissions the mode allows. */
  write: z.boolean().default(false),
  /** `interactive`: a `claude` session in a new herdr tab that I can watch. */
  mode: z.enum(['headless', 'interactive']).default('headless'),
  /** Interactive only: the session gets Claude in Chrome. */
  browser: z.enum(['chrome']).optional()
})
export type AgentStep = z.infer<typeof AgentStep>

export const ScriptStep = StepBase.extend({
  type: z.literal('script'),
  /** An executable file in the routine folder, with a shebang line. */
  run: RoutineFile,
  /** "Can write". The app can't limit a script, so this only tells the report it may change things. */
  write: z.boolean().default(false)
})
export type ScriptStep = z.infer<typeof ScriptStep>

/** A step that waits for me. `approve` is a gate: the next steps get only what I approved. */
export const HumanStep = StepBase.extend({
  type: z.literal('human'),
  kind: z.literal('approve')
})
export type HumanStep = z.infer<typeof HumanStep>

/** Always the last step: what the run did, and what it changed in the world. */
export const ReportStep = StepBase.extend({
  type: z.literal('report'),
  /** Steps whose output the report shows in full under the summary. */
  show: z.array(Id).default([]),
  /** What to put first, in my words. */
  focus: z.string().optional()
})
export type ReportStep = z.infer<typeof ReportStep>

export const Step = z.discriminatedUnion('type', [
  SourceStep,
  AgentStep,
  ScriptStep,
  HumanStep,
  ReportStep
])
export type Step = z.infer<typeof Step>

/** Steps that run at the same time. Human and report steps can't be in a group. */
export const ParallelGroup = z.object({
  parallel: z.array(z.discriminatedUnion('type', [SourceStep, AgentStep, ScriptStep])).min(2)
})
export type ParallelGroup = z.infer<typeof ParallelGroup>

export const PipelineEntry = z.union([ParallelGroup, Step])
export type PipelineEntry = z.infer<typeof PipelineEntry>

export function isParallel(entry: PipelineEntry): entry is ParallelGroup {
  return 'parallel' in entry
}

/** All steps in order; the steps of a group stay in their written order. */
export function flatSteps(entries: PipelineEntry[]): Step[] {
  return entries.flatMap((entry) => (isParallel(entry) ? entry.parallel : [entry]))
}

/** Steps that may change things in the world, so the report must say what they changed. */
export function canWrite(step: Step): boolean {
  return (step.type === 'agent' || step.type === 'script') && step.write
}

// ---------- Routine ----------

/** Frontmatter of `routines/<id>/routine.md`. The body is a free description. */
export const RoutineDefinition = z
  .object({
    title: z.string(),
    description: z.string(),
    icon: EntryIcon,
    schedule: Schedule,
    /** `each`: one run per missed day. `latest`: one run for today only. */
    missedRuns: z.enum(['each', 'latest']).default('latest'),
    /**
     * Which days a run covers. `dayBefore`: the day before the run.
     * `sinceApproved`: every day since my last approved run; a newer run then
     * replaces older runs that have not passed their first gate.
     */
    covers: z.enum(['dayBefore', 'sinceApproved']).default('dayBefore'),
    /** Saturday and Sunday are never covered. */
    skipWeekends: z.boolean().default(false),
    /** Default model for agent steps. Unset: the model from Settings. */
    model: z.string().optional(),
    /** Unset: the herdr workspace from Settings. */
    herdrWorkspace: z.string().optional(),
    /** "Open in terminal" reuses the tab with this name. */
    herdrTab: z.string().trim().min(1).optional(),
    /** How often the retro looks at the runs and proposes better prompts and scripts. */
    retro: z.enum(['daily', 'weekly', 'monthly', 'off']).default('off'),
    paused: z.boolean().default(false),
    steps: z.array(PipelineEntry).min(1)
  })
  .superRefine((routine, ctx) => {
    for (const message of pipelineProblems(routine.steps)) {
      ctx.addIssue({ code: 'custom', path: ['steps'], message })
    }
  })
export type RoutineDefinition = z.infer<typeof RoutineDefinition>

/** What is wrong with a list of steps, in plain words. Empty when it is fine. */
export function pipelineProblems(entries: PipelineEntry[]): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  entries.forEach((entry, index) => {
    const group = isParallel(entry) ? entry.parallel : [entry]
    const before = new Set(seen)
    for (const step of group) {
      if (RESERVED_IDS.includes(step.id)) {
        problems.push(`Step id "${step.id}" is kept for the app.`)
      }
      if (seen.has(step.id)) problems.push(`Two steps have the id "${step.id}".`)
      seen.add(step.id)
      // A step in a group can't read a step of the same group: they run at the same time.
      for (const input of step.inputs) {
        if (!before.has(input)) {
          problems.push(`Step "${step.id}" reads "${input}", which is not an earlier step.`)
        }
      }
      if (step.type === 'report') {
        for (const shown of step.show) {
          if (!before.has(shown)) {
            problems.push(`The report shows "${shown}", which is not an earlier step.`)
          }
        }
        if (index !== entries.length - 1) problems.push('The report step must be the last step.')
      }
      if (step.type === 'agent') {
        if (step.browser && step.mode !== 'interactive') {
          problems.push(`Step "${step.id}" can use the browser only when it is interactive.`)
        }
        if (step.write && step.tools.length > 0) {
          problems.push(`Step "${step.id}" can write, so it gets all tools; remove its tools list.`)
        }
      }
    }
  })
  const last = entries.at(-1)
  if (!last || isParallel(last) || last.type !== 'report') {
    problems.push('The last step must be a report step.')
  }
  return problems
}

// ---------- Sources ----------

/** Frontmatter of `sources/<id>/source.md`. The body is the prompt. */
export const SourceDefinition = z.object({
  title: z.string(),
  description: z.string(),
  icon: EntryIcon,
  /**
   * `period`: the source collects one day, which doesn't change once it is
   * over, so it is saved and every routine reuses it. `never`: it describes
   * what is true now, and runs on every run.
   */
  reuse: z.enum(['period', 'never']).default('never'),
  /** Read-only tools the source run may use. */
  tools: z.array(z.string()),
  /** Unset: the source model from Settings. */
  model: z.string().optional(),
  /** `script` runs `sources/<id>/run.sh` instead of Claude. */
  kind: z.enum(['prompt', 'script']).default('prompt'),
  /**
   * What data I want, in my words, from the source form. Kept so the form can
   * tell when it changed and the prompt or run.sh must be written again.
   */
  ask: z.string().optional()
})
export type SourceDefinition = z.infer<typeof SourceDefinition>

// ---------- Run files: runs/<date>/<routineId>/<runId>/ ----------

/** A day ("2026-11-06"), local time, when the run started. */
const DateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
/** `HHMM-xxxx`, e.g. "0930-a1b2": sorts by start time, unique in a day. */
export const RunId = z.string().regex(/^\d{4}-[a-z0-9]{4}$/, 'expected a run id')

export const RunRef = z.object({ date: DateKey, routineId: Id, runId: RunId })
export type RunRef = z.infer<typeof RunRef>

export const StepState = z.enum([
  'pending',
  'running',
  /** A source step that used cached data. */
  'reused',
  /** A human or report step that waits for me. */
  'waiting',
  'done',
  'failed',
  /** Not run, e.g. the steps between a gate where I approved nothing and the report. */
  'skipped'
])
export type StepState = z.infer<typeof StepState>

/** An interactive agent step going on in a herdr tab. */
export const InteractiveSession = z.object({
  workspaceId: z.string(),
  tabId: z.string(),
  paneId: z.string(),
  tabLabel: z.string()
})
export type InteractiveSession = z.infer<typeof InteractiveSession>

export const StepRun = z.object({
  state: StepState,
  startedAt: z.iso.datetime().optional(),
  finishedAt: z.iso.datetime().optional(),
  error: z.string().optional(),
  /** Claude session of an agent step, to resume it. */
  sessionId: z.string().optional(),
  /** `claude --resume` only finds a session from the folder it ran in. */
  cwd: z.string().optional(),
  interactive: InteractiveSession.optional()
})
export type StepRun = z.infer<typeof StepRun>

export const RunState = z.enum([
  'running',
  /** Stopped at a human or report step. */
  'waiting',
  'failed',
  /** I clicked Done on the report. */
  'done',
  'dismissed',
  /** A newer run of the routine covers its days, so this one stopped. */
  'replaced'
])
export type RunState = z.infer<typeof RunState>

/** `run.json`: the app's bookkeeping for one run. */
export const RunFile = z.object({
  routineId: Id,
  runId: RunId,
  trigger: z.enum(['schedule', 'manual']),
  /** The day the run is for. A missed run made later is still for its own day. */
  forDate: DateKey,
  /** The days the run's sources collect, oldest first. Unset in runs from before covered days. */
  covers: z.array(DateKey).optional(),
  /** The newer run that replaced this one. */
  replacedBy: RunRef.optional(),
  /** "Get fresh data": sources ran even when they had cached data. */
  fresh: z.boolean().default(false),
  /** The routine's commit in ~/routines when the run started, so a retro knows which prompt ran. */
  routineCommit: z.string().optional(),
  state: RunState,
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Includes the retro steps when the retro was due. */
  steps: z.record(z.string(), StepRun),
  /** Set when the retro was due for this run, so its steps show in the step bar. */
  retro: z.boolean().default(false)
})
export type RunFile = z.infer<typeof RunFile>

/**
 * Files in each step folder:
 * - source step: `<sourceId>.md`, one for each source
 * - agent and script steps: `output.md`, plus `changes.json` when it can write
 * - agent step that gave up: `failed.md`, with the reason
 * - approve gate: `things.json` (copied from the step before), `approved.json`
 * - report: `report.json`, and `feedback.md` with my notes
 */
export const STEP_FILES = {
  output: 'output.md',
  failed: 'failed.md',
  changes: 'changes.json',
  things: 'things.json',
  approved: 'approved.json',
  report: 'report.json',
  feedback: 'feedback.md',
  /** Written by the app for agent steps: the full prompt the step got. */
  prompt: 'prompt.md'
} as const

/** One change in the world, e.g. a sent Slack message. Steps that can write must record them. */
export const Change = z.object({
  /** Short, e.g. "Sent the standup message". */
  what: z.string().min(1),
  /** E.g. "Slack #team-app", "Confluence: On-call rota", "GitHub PR #212". */
  where: z.string().min(1),
  link: z.string().url().optional()
})
export type Change = z.infer<typeof Change>

/** `changes.json`. An empty list means the step changed nothing. */
export const Changes = z.object({ changes: z.array(Change) })
export type Changes = z.infer<typeof Changes>

/** Something to approve at a gate, e.g. one Slack message. */
export const Thing = z.object({
  id: Id,
  title: z.string(),
  summary: z.string(),
  status: z.enum(['info', 'success', 'warning', 'error']).default('info'),
  blocks: z.array(Block),
  /**
   * Retro proposals only: when I approve this, the app writes the text of
   * this markdown block to this file of the routine, and commits.
   */
  apply: z.object({ file: RoutineFile, fromBlock: Id }).optional()
})
export type Thing = z.infer<typeof Thing>

/** `things.json`: what the step before a gate must write. */
export const Things = z.object({ things: z.array(Thing) })
export type Things = z.infer<typeof Things>

/** `approved.json`: the things I approved, after my edits. Empty: I approved nothing. */
export const ApprovedThings = z.object({
  approvedAt: z.iso.datetime(),
  things: z.array(Thing)
})
export type ApprovedThings = z.infer<typeof ApprovedThings>

/** `report.json`, written by the app at the report step. */
export const Report = z.object({
  /** 1–3 sentences from a Sonnet run. */
  summary: z.string(),
  /** From every `changes.json`, in step order. Built by the app, not by an agent. */
  changes: z.array(Change.extend({ stepId: Id })),
  /**
   * Plain-words warnings, e.g. a step that can write recorded no changes,
   * or an interactive step could use any tool.
   */
  warnings: z.array(z.string()).default([]),
  /** The outputs listed in the report step's `show`. */
  shown: z.array(z.object({ stepId: Id, text: z.string() })).default([])
})
export type Report = z.infer<typeof Report>

/** One run as the renderer sees it. */
export interface Run {
  ref: RunRef
  routineTitle: string
  file: RunFile
  /** The steps of the routine when the run started, with the retro steps added when due. */
  steps: Step[]
  /**
   * The ids of each parallel group, in `steps` order, so the step bar can show
   * which steps ran at the same time. `steps` alone has lost the grouping.
   */
  parallel?: string[][]
  /** The step that waits for me, if any. */
  waitingStepId?: string
  /** Set when the waiting step is an approve gate. */
  things?: Things
  /** Set for gates I have already passed, by step id. */
  approved?: Record<string, ApprovedThings>
  report?: Report
  feedback?: string
}

export const RunFilter = z.object({
  routineId: Id.optional(),
  states: z.array(RunState).optional(),
  /** Newest first; unset: all. */
  limit: z.number().int().positive().optional()
})
export type RunFilter = z.infer<typeof RunFilter>
