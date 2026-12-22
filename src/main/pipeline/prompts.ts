import type { Change } from '@shared/pipeline'
import type { PipelineSource } from '../routines'
import { describeDay } from './periods'

/** The standard block shapes, in the TypeScript notation the output contracts use. */
export const BLOCK_TYPES = `type Block = { id: string /* kebab-case, unique in the thing */; label?: string } & (
  | { type: "markdown"; text: string; original?: string /* current text at the target, to show a diff */; editable?: boolean }
  | { type: "form"; fields: { key: string; label: string; kind: "text" | "textarea" | "select"; value: string; options?: string[] }[] }
  | { type: "tableRow"; columns: { key: string; label: string; value: string; original?: string }[]; editable?: boolean }
  | { type: "checklist"; items: { id: string; label: string; checked: boolean; detail?: string }[] }
  | { type: "links"; links: { label: string; target: { kind: "url"; url: string } | { kind: "file"; path: string } }[] }
)`

/** What a source collects: one day, or what is true now for a run. */
export type SourceAsk =
  { kind: 'day'; day: string } | { kind: 'now'; runDay: string; covers: string[] }

export function sourcePrompt(source: PipelineSource, ask: SourceAsk): string {
  const what =
    ask.kind === 'day'
      ? `Collect for ${describeDay(ask.day)} (${ask.day}), local time, from 00:00 to 24:00.`
      : `Collect what is true now. The run is on ${describeDay(ask.runDay)} (${ask.runDay}). ${coversText(ask.covers)}`
  return [
    source.prompt.trim(),
    '---',
    what,
    'Only read; never write, send or change anything.',
    'Print only the collected data, as markdown, as your final message. Other steps read it as it is.'
  ].join('\n\n')
}

/** "It covers Monday 30 November 2026." or "It covers 2 days: …". */
export function coversText(covers: string[]): string {
  if (covers.length === 1) return `It covers ${describeDay(covers[0])}.`
  return `It covers ${covers.length} days: ${covers.map(describeDay).join(', ')}.`
}

/** The files one earlier step passes on. */
export interface PromptInput {
  stepId: string
  files: string[]
  /** A source step's files for each covered day, oldest first. */
  byDay?: { day: string; files: string[] }[]
}

export interface AgentPromptOptions {
  routineTitle: string
  forDate: string
  /** Unset in runs from before covered days. */
  covers?: string[]
  /** The routine's prompt file for this step. */
  task: string
  inputs: PromptInput[]
  stepDir: string
  /** The next step is an approve gate, so the step must write things.json. */
  things: boolean
  /** The step can write, so it must say what it changed in changes.json. */
  changes: boolean
  interactive: boolean
}

/** The full prompt of an agent step: the routine's task, its inputs, and the output contract. */
export function agentPrompt(options: AgentPromptOptions): string {
  return [
    options.task.trim(),
    contextSection(options),
    inputsSection(options.inputs),
    outputContract(options)
  ].join('\n\n')
}

function contextSection(options: AgentPromptOptions): string {
  const intro = `This is one step of the routine "${options.routineTitle}"`
  if (!options.covers) return `## Context\n\n${intro}, for ${options.forDate} (local date).`
  return `## Context\n\n${intro}, run on ${describeDay(options.forDate)} (${options.forDate}). ${coversText(options.covers)}`
}

function inputsSection(inputs: PromptInput[]): string {
  if (inputs.length === 0) return '## Inputs\n\n_This step has no inputs from earlier steps._'
  const list = (files: string[]): string => files.map((f) => `\`${f}\``).join(', ')
  const lines = inputs.map((input) => {
    const days = input.byDay?.filter((day) => day.files.length > 0) ?? []
    if (days.length === 0) {
      return `- From step \`${input.stepId}\`: ${input.files.length > 0 ? list(input.files) : '_no files_'}`
    }
    const dayLines = days.map((day) => `  - ${describeDay(day.day)}: ${list(day.files)}`)
    if (input.files.length > 0) dayLines.push(`  - Not about one day: ${list(input.files)}`)
    return [`- From step \`${input.stepId}\`, by day:`, ...dayLines].join('\n')
  })
  return `## Inputs\n\nRead these files from earlier steps:\n\n${lines.join('\n')}`
}

const THINGS_TYPE = `\`\`\`ts
type Things = { things: Thing[] } // { "things": [] } when there is nothing to approve

type Thing = {
  id: string // kebab-case (a-z, 0-9, -), unique in this file
  title: string
  summary: string // one or two sentences
  status?: "info" | "success" | "warning" | "error"
  blocks: Block[] // what I review and can edit before I approve
}

${BLOCK_TYPES}
\`\`\``

const CHANGES_TYPE = `\`\`\`ts
type Changes = {
  changes: {
    what: string // short, e.g. "Sent the standup message"
    where: string // e.g. "Slack #team-app", "GitHub PR #212"
    link?: string // URL of what you changed, when there is one
  }[] // [] when you changed nothing
}
\`\`\``

function outputContract(options: AgentPromptOptions): string {
  const dir = options.stepDir
  const files: string[] = []
  if (options.things) {
    files.push(
      `- \`${dir}/things.json\`: the things I will review at the next step, where I approve all, some or none. Only what I approve goes on to the later steps. It must match:\n\n${THINGS_TYPE}`
    )
  }
  if (options.changes) {
    files.push(
      `- \`${dir}/changes.json\`: every change you made outside this folder (a sent message, an edited page, a new ticket). The app shows it to me in the report, so leave nothing out. It must match:\n\n${CHANGES_TYPE}`
    )
  }
  files.push(
    `- \`${dir}/output.md\`: what you found or did, in markdown, for me and for the next steps. Write it last: the app takes the step as done once it is there.`
  )
  const fail = `If you can't do the task at all, or the task tells you to fail, write the reason in \`${dir}/failed.md\` instead of \`output.md\`, then stop. The step fails with that reason, and I can retry it.`
  const rules = [
    options.changes
      ? `${fail} Do this only before you change anything: a retry runs the whole step again, so a change you already made would happen twice. If you already changed something, do not write \`failed.md\`. Finish, write \`changes.json\`, and say in \`output.md\` what is missing.`
      : fail,
    options.changes
      ? 'You may change things in the world when the task asks for it.'
      : `Only read. Never write, send or change anything, except your files in \`${dir}\`.`,
    options.interactive
      ? 'I am watching this session. Ask me when you are unsure.'
      : 'Do not ask questions; nobody will answer.'
  ]
  return [
    '## Output',
    'Write these files with the Write tool:',
    files.join('\n'),
    rules.map((rule) => `- ${rule}`).join('\n')
  ].join('\n\n')
}

export interface SummaryPromptOptions {
  routineTitle: string
  focus?: string
  outputs: { stepId: string; path: string }[]
  changes: (Change & { stepId: string })[]
}

/** The report's summary run: 1–3 sentences from the step outputs. */
export function summaryPrompt(options: SummaryPromptOptions): string {
  const outputs =
    options.outputs.length > 0
      ? options.outputs.map((o) => `- \`${o.stepId}\`: \`${o.path}\``).join('\n')
      : '_No step wrote an output._'
  const changes =
    options.changes.length > 0
      ? options.changes.map((c) => `- ${c.what} (${c.where}), by \`${c.stepId}\``).join('\n')
      : '_Nothing was changed._'
  return [
    `You write the summary at the end of a run of my routine "${options.routineTitle}".`,
    `## Step outputs\n\nRead these files:\n\n${outputs}`,
    `## What the run changed\n\n${changes}`,
    options.focus ? `## Put this first\n\n${options.focus.trim()}` : '',
    '## Output\n\nPrint only the summary as your final message: 1 to 3 short sentences in plain, simple English. Say what matters to me, not how the run went step by step. Only read; never write, send or change anything. Do not ask questions; nobody will answer.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** What a run folder holds and what to learn from it: for the retro step and the retro chat. */
export const RETRO_GUIDE = `Each run folder has \`run.json\` (the state of each step, with errors), \`routine.json\` (the steps as they were), \`history.ndjson\` when a step failed or I retried it, and one folder for each step:

- \`output.md\`: what the step found or did. \`prompt.md\`: the prompt it got.
- At an approve gate: \`things.json\` is what was proposed, \`approved.json\` is what I approved, after my edits. Things left out of \`approved.json\` are things I did not approve.
- \`report/report.json\`: the summary, the changes and the warnings. \`report/feedback.md\`: my answer to "What could be better?". Trust my notes over your own guesses.

## What to look for

- My edits at the gates: the strongest signal. What did I change, again and again?
- Things I did not approve, and runs I dismissed.
- Failures and retries.
- My feedback notes.

Look for patterns, not one-offs. A pattern is the same kind of edit in two or more runs, even when the words or topics are different. If nothing teaches anything new, propose nothing.`

export interface RetroRunInfo {
  forDate: string
  state: string
  dir: string
}

export interface RetroPromptOptions {
  routineId: string
  routineTitle: string
  routineDir: string
  /** Prompt and script files of the routine's steps, from the routine folder. */
  files: string[]
  runs: RetroRunInfo[]
  stepDir: string
}

/** The built-in retro step: it proposes better prompts and scripts as things to approve. */
export function retroPrompt(options: RetroPromptOptions): string {
  const runs = options.runs
    .map((run) => `- ${run.forDate} (${run.state}): \`${run.dir}\``)
    .join('\n')
  const files = options.files.map((file) => `- \`${file}\``).join('\n')
  return `# Retro

You run the retro of my routine "${options.routineTitle}" in Daybreak, my personal app. A routine is a list of steps (sources, Claude agents, scripts, approve gates and a report). Your job: learn from its recent runs, and propose better prompts and scripts, so the next runs do more of what I want with less fixing by me.

## The routine

The routine folder is \`${options.routineDir}\`. \`routine.md\` lists the steps. The files the steps use:

${files || '_No prompt or script files._'}

## The runs since the last retro

${runs}

${RETRO_GUIDE}

## Output

Write these files with the Write tool:

- \`${options.stepDir}/things.json\`: one thing for each file you want to change. I approve each one on its own. Each thing has one markdown block with the full new text of the file, and \`apply\` says which file and block, for example \`"apply": { "file": "analyse.md", "fromBlock": "new-text" }\`. Set the block's \`original\` to the current text of the file, so I see a diff. The file is a path inside the routine folder; never \`routine.md\`. Use \`{ "things": [] }\` when you propose nothing. It must match:

\`\`\`ts
type Things = { things: (Thing & { apply: { file: string; fromBlock: string } })[] }
\`\`\`

${THINGS_TYPE}

- \`${options.stepDir}/output.md\`: what you learned, in a few short bullets. Write it last.

Rules for the new text: plain, simple English and short sentences. Keep what works. Write general rules that apply to many runs. You may use an example from my edits to show what a rule means, but the rule itself must not name one task, ticket, PR, person or project. Ask yourself: will this rule still make sense next month? If not, make it more general or leave it out. Only read; never write, send or change anything outside \`${options.stepDir}\`. Do not ask questions; nobody will answer.`
}
