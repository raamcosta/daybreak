import { z } from 'zod'

/**
 * The shared data model. Everything that crosses a boundary — files in
 * ~/routines, Claude output, IPC — is parsed with these schemas.
 * See docs/design.md for the meaning of each part.
 */

export const Weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
export type Weekday = z.infer<typeof Weekday>

const Time = z.string().regex(/^\d{2}:\d{2}$/, 'expected HH:MM')

/** A day of the month. A month without it (e.g. 31 in April) runs on its last day. */
export const MonthDay = z.number().int().min(1).max(31)

/** Runs on these weekdays. */
export interface WeeklySchedule {
  days: Weekday[]
  time: string
}

/** Runs on these days of the month. */
export interface MonthlySchedule {
  monthDays: number[]
  time: string
}

export type Schedule = WeeklySchedule | MonthlySchedule

/**
 * When a routine runs: `{ days, time }` (weekly) or `{ monthDays, time }` (monthly).
 * Read as one object, not a `z.union`, so a mistake gets a plain message
 * instead of "Invalid input" for the whole schedule.
 */
export const Schedule = z
  .object({
    days: z.array(Weekday).min(1).optional(),
    monthDays: z
      .array(MonthDay)
      .min(1)
      .refine(
        (days) => new Set(days).size === days.length,
        'Each day of the month can be listed once.'
      )
      .optional(),
    time: Time
  })
  .superRefine((schedule, ctx) => {
    if (schedule.days && schedule.monthDays) {
      ctx.addIssue({
        code: 'custom',
        message: 'Use either days (weekly) or monthDays (monthly), not both.'
      })
    }
    if (!schedule.days && !schedule.monthDays) {
      ctx.addIssue({ code: 'custom', message: 'Needs days (weekly) or monthDays (monthly).' })
    }
  })
  .transform(({ days, monthDays, time }): Schedule =>
    monthDays ? { monthDays, time } : { days: days ?? [], time }
  )

export function isMonthly(schedule: Schedule): schedule is MonthlySchedule {
  return 'monthDays' in schedule
}

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'expected kebab-case id')

export const Period = z.enum(['day', 'week'])
export type Period = z.infer<typeof Period>

// ---------- Definitions (frontmatter of the .md files) ----------

/**
 * A lucide icon name from `ENTRY_ICONS`. Any other text is kept as it is, so
 * a hand edit or an icon dropped from the list never stops a file from
 * loading; the screens show the default icon for it. A value that is not
 * text at all is dropped for the same reason.
 */
export const EntryIcon = z.string().trim().min(1).optional().catch(undefined)

/** Frontmatter of `sources/<id>/source.md`. The body is the prompt. */
export const SourceDefinition = z.object({
  title: z.string(),
  description: z.string(),
  icon: EntryIcon,
  /** Read-only tools the source run may use. */
  tools: z.array(z.string()),
  /** Unset: the source model from Settings. */
  model: z.string().optional(),
  /** `script` runs `sources/<id>/run.sh` instead of Claude. */
  kind: z.enum(['prompt', 'script']).default('prompt')
})
export type SourceDefinition = z.infer<typeof SourceDefinition>

export const OutputType = z.enum(['proposal', 'report', 'reminder'])
export type OutputType = z.infer<typeof OutputType>

/**
 * How the approved writes run. `headless`: a `claude -p` run the app watches.
 * `interactive`: a `claude` session in a new herdr tab, which I watch and can
 * step into, for writes a tool can't do safely on its own (e.g. editing only
 * my cells of a shared page in the browser).
 */
export const ExecuteSettings = z.object({
  mode: z.enum(['headless', 'interactive']).default('headless'),
  /** `chrome`: the session gets Claude in Chrome. Interactive only. */
  browser: z.enum(['chrome']).optional(),
  /** `ask`: tools outside the allowed list ask me first. `all`: nothing asks. Interactive only. */
  permissions: z.enum(['ask', 'all']).default('ask')
})
export type ExecuteSettings = z.infer<typeof ExecuteSettings>

/** Frontmatter of `routines/<id>/routine.md`. The body is a free description. */
export const RoutineDefinition = z.object({
  title: z.string(),
  description: z.string(),
  icon: EntryIcon,
  schedule: Schedule,
  period: Period.default('day'),
  sources: z.array(Id),
  output: OutputType,
  /** The only tools the execute run may use. Empty for reports and reminders. */
  writeTools: z.array(z.string()).default([]),
  execute: ExecuteSettings.default({ mode: 'headless', permissions: 'ask' }),
  /** `each`: one run per missed period. `latest`: one run for the newest period. */
  missedRuns: z.enum(['each', 'latest']).default('latest'),
  expires: z.enum(['end-of-day', 'end-of-period', 'never']).default('end-of-day'),
  deadline: Time.optional(),
  batchApprove: z.boolean().default(false),
  /** Unset: the plan model from Settings. */
  model: z.string().optional(),
  /** Unset: the herdr workspace from Settings. */
  herdrWorkspace: z.string().optional(),
  /** "Open in terminal" reuses the tab with this name. Unset: a new tab named after the item. */
  herdrTab: z.string().trim().min(1).optional(),
  retro: z.enum(['daily', 'weekly', 'off']).default('daily'),
  paused: z.boolean().default(false)
})
export type RoutineDefinition = z.infer<typeof RoutineDefinition>

export interface Source {
  id: string
  definition: SourceDefinition
  prompt: string
  dir: string
}

/** One file in `data/<period>/<sourceId>.md`. */
export interface SourceDataFile {
  sourceId: string
  period: string
  path: string
  content: string
}

export interface Routine {
  id: string
  definition: RoutineDefinition
  description: string
  planPrompt: string
  executePrompt: string
  learnings: string
  dir: string
}

// ---------- Blocks: what an item shows and what I can edit ----------

const BlockBase = z.object({
  id: Id,
  label: z.string().optional()
})

export const MarkdownBlock = BlockBase.extend({
  type: z.literal('markdown'),
  text: z.string(),
  /** The current text at the target, so the UI can show a diff. */
  original: z.string().optional(),
  editable: z.boolean().default(true)
})

export const FormField = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'textarea', 'select']),
  value: z.string(),
  options: z.array(z.string()).optional()
})

export const FormBlock = BlockBase.extend({
  type: z.literal('form'),
  fields: z.array(FormField)
})

export const TableRowBlock = BlockBase.extend({
  type: z.literal('tableRow'),
  columns: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      value: z.string(),
      original: z.string().optional()
    })
  ),
  editable: z.boolean().default(true)
})

export const ChecklistBlock = BlockBase.extend({
  type: z.literal('checklist'),
  items: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      checked: z.boolean(),
      detail: z.string().optional()
    })
  )
})

export const OpenTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('url'), url: z.string().url() }),
  z.object({ kind: z.literal('file'), path: z.string() }),
  z.object({ kind: z.literal('claude-session'), sessionId: z.string(), cwd: z.string() })
])
export type OpenTarget = z.infer<typeof OpenTarget>

export const LinksBlock = BlockBase.extend({
  type: z.literal('links'),
  links: z.array(z.object({ label: z.string(), target: OpenTarget }))
})

export const Block = z.discriminatedUnion('type', [
  MarkdownBlock,
  FormBlock,
  TableRowBlock,
  ChecklistBlock,
  LinksBlock
])
export type Block = z.infer<typeof Block>

// ---------- Write actions: what the execute run will do ----------

export const WriteAction = z.object({
  id: Id,
  /** Short human line, e.g. "Create Jira ticket". */
  title: z.string(),
  /** Where it writes, e.g. "ABC project" or "Notes: Dailies/November/05-11-26.md". */
  target: z.string(),
  /** The tool the execute run will use. Must be in the routine's writeTools. */
  tool: z.string(),
  /** Blocks whose (edited) content this action writes. The final check shows them. */
  contentFrom: z.array(Id).default([]),
  /** Extra fixed inputs, shown in the final check. */
  params: z.record(z.string(), z.unknown()).default({}),
  /** I can switch single actions off in the final check. */
  enabled: z.boolean().default(true)
})
export type WriteAction = z.infer<typeof WriteAction>

// ---------- Item files ----------

/** `items/<date>/<routine>/<item>/proposal.json`, written by the plan run. */
export const Proposal = z.object({
  id: Id,
  kind: OutputType,
  title: z.string(),
  summary: z.string(),
  status: z.enum(['info', 'success', 'warning', 'error']).default('info'),
  blocks: z.array(Block),
  /** Empty for reports and reminders. */
  actions: z.array(WriteAction).default([])
})
export type Proposal = z.infer<typeof Proposal>

/** What the plan run must print as its final result: one or more items. */
export const PlanOutput = z.object({ items: z.array(Proposal) })
export type PlanOutput = z.infer<typeof PlanOutput>

/** `approved.json`: the proposal after my edits, plus when I approved it. */
export const Approved = Proposal.extend({
  approvedAt: z.iso.datetime()
})
export type Approved = z.infer<typeof Approved>

export const ActionResult = z.object({
  actionId: Id,
  status: z.enum(['done', 'already-done', 'failed', 'skipped']),
  detail: z.string().optional(),
  link: z.string().url().optional()
})
export type ActionResult = z.infer<typeof ActionResult>

/** `result.json`, written after the execute run. */
export const Result = z.object({
  finishedAt: z.iso.datetime(),
  actions: z.array(ActionResult)
})
export type Result = z.infer<typeof Result>

export const ItemState = z.enum([
  'pending',
  'approved',
  'executing',
  'done',
  'partly-done',
  'failed',
  'dismissed',
  'expired'
])
export type ItemState = z.infer<typeof ItemState>

/** `state.json`: the app's own bookkeeping for one item. */
export const ItemStatus = z.object({
  state: ItemState,
  /** Period the item is for, e.g. "2026-11-05" or "2026-W45". */
  period: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().optional(),
  deadlineAt: z.iso.datetime().optional(),
  seenAt: z.iso.datetime().optional()
})
export type ItemStatus = z.infer<typeof ItemStatus>

export const RunKind = z.enum(['source', 'plan', 'execute', 'retro', 'builder'])
export type RunKind = z.infer<typeof RunKind>

/** `sessions.json`: Claude session ids of the runs for one item. */
export const Sessions = z.array(
  z.object({
    kind: RunKind,
    sessionId: z.string(),
    /** `claude --resume` only finds a session from the folder it ran in. */
    cwd: z.string(),
    startedAt: z.iso.datetime()
  })
)
export type Sessions = z.infer<typeof Sessions>

/**
 * `items/<period>/<routine>/.runs/<id>.json`: a source, plan or execute run
 * that failed, so the UI can show why and resume its session. Successful plan
 * runs are kept too, so a later success still hides a failure after a restart.
 */
export const RunRecord = z.object({
  id: z.string(),
  kind: RunKind,
  routineId: z.string(),
  period: z.string(),
  sourceId: z.string().optional(),
  itemId: z.string().optional(),
  status: z.enum(['success', 'error', 'usage-limit', 'cancelled']),
  error: z.string().optional(),
  sessionId: z.string().optional(),
  cwd: z.string(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  /** Set when I hid its card in Today. */
  hiddenAt: z.iso.datetime().optional()
})
export type RunRecord = z.infer<typeof RunRecord>

/**
 * `interactive.json`: an interactive execute run still going on in a herdr
 * tab. Removed once the app has read its report. `actionIds` are the actions
 * this run was asked to do (all enabled ones, or the failed ones on a retry).
 */
export const InteractiveRun = z.object({
  workspaceId: z.string(),
  tabId: z.string(),
  paneId: z.string(),
  tabLabel: z.string(),
  sessionId: z.string(),
  startedAt: z.iso.datetime(),
  actionIds: z.array(Id)
})
export type InteractiveRun = z.infer<typeof InteractiveRun>

/** One item as the renderer sees it. */
export interface Item {
  routineId: string
  itemId: string
  dir: string
  status: ItemStatus
  proposal: Proposal
  approved?: Approved
  result?: Result
  /** Set while an interactive execute run is going on. */
  interactive?: InteractiveRun
  /** My answer to "Why did you change this?" (`why.md`). */
  why?: string
}

// ---------- Loading from ~/routines ----------

/** A source, routine or item that could not be read, so the UI can show why. */
export interface LoadError {
  id: string
  dir: string
  error: string
}

export interface Loaded<T> {
  entries: T[]
  errors: LoadError[]
}

/** A day ("2026-11-05") or an ISO week ("2026-W45"). */
export const PeriodKey = z.string().regex(/^\d{4}-(\d{2}-\d{2}|W\d{2})$/, 'expected a period')

/** Points at `items/<period>/<routineId>/<itemId>/`. */
export const ItemRef = z.object({ period: PeriodKey, routineId: Id, itemId: Id })
export type ItemRef = z.infer<typeof ItemRef>

export const ItemFilter = z.object({
  period: PeriodKey.optional(),
  routineId: Id.optional(),
  states: z.array(ItemState).optional()
})
export type ItemFilter = z.infer<typeof ItemFilter>
