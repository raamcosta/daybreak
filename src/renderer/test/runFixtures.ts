import { RoutineDefinition, type Routine } from '@shared/model'
import {
  RETRO_APPROVE_STEP_ID,
  RETRO_STEP_ID,
  RunFile,
  Step,
  Thing,
  type Report,
  type Run,
  type RunState,
  type StepState
} from '@shared/pipeline'

export const DATE = '2026-11-05'

export function routine(id: string, title: string, icon?: string): Routine {
  return {
    id,
    definition: RoutineDefinition.parse({
      title,
      icon,
      description: `${title} routine`,
      schedule: { days: ['mon'], time: '08:00' },
      sources: [],
      output: 'report'
    }),
    description: '',
    planPrompt: '',
    executePrompt: '',
    learnings: '',
    dir: `/routines/routines/${id}`
  }
}

interface StepSpec {
  step: Record<string, unknown> & { id: string; type: string }
  state: StepState
  error?: string
  interactive?: { tabLabel: string }
}

export function makeRun(options: {
  routineId: string
  routineTitle: string
  runId: string
  state: RunState
  steps: StepSpec[]
  parallel?: string[][]
  things?: Thing[]
  report?: Report
  approved?: Record<string, Thing[]>
  feedback?: string
  startedAt?: string
}): Run {
  const startedAt = options.startedAt ?? `${DATE}T08:30:00.000Z`
  const waiting = options.steps.find(
    (s) => s.state === 'waiting' && (s.step.type === 'human' || s.step.id === RETRO_APPROVE_STEP_ID)
  )
  return {
    ref: { date: DATE, routineId: options.routineId, runId: options.runId },
    routineTitle: options.routineTitle,
    file: RunFile.parse({
      routineId: options.routineId,
      runId: options.runId,
      trigger: 'schedule',
      forDate: DATE,
      state: options.state,
      startedAt,
      updatedAt: startedAt,
      steps: Object.fromEntries(
        options.steps.map((s) => [
          s.step.id,
          {
            state: s.state,
            error: s.error,
            interactive: s.interactive && {
              workspaceId: 'w1',
              tabId: 't1',
              paneId: 'p1',
              tabLabel: s.interactive.tabLabel
            }
          }
        ])
      )
    }),
    steps: options.steps.map((s) => Step.parse(s.step)),
    parallel: options.parallel,
    waitingStepId: waiting?.step.id ?? options.steps.find((s) => s.state === 'waiting')?.step.id,
    things: options.things && { things: options.things },
    approved:
      options.approved &&
      Object.fromEntries(
        Object.entries(options.approved).map(([id, things]) => [
          id,
          { approvedAt: startedAt, things }
        ])
      ),
    report: options.report,
    feedback: options.feedback
  }
}

export function markdownThing(id: string, title: string, text: string): Thing {
  return Thing.parse({
    id,
    title,
    summary: `${title}, ready to send.`,
    blocks: [{ id: 'text', type: 'markdown', label: 'Text', text }]
  })
}

/** Standup notes, waiting at its approve gate with two things. */
export function gateRun(): Run {
  return makeRun({
    routineId: 'standup',
    routineTitle: 'Standup notes',
    runId: '0830-aaaa',
    state: 'waiting',
    steps: [
      { step: { id: 'activity', type: 'source', sources: ['team'] }, state: 'reused' },
      { step: { id: 'draft', type: 'agent', prompt: 'draft.md' }, state: 'done' },
      { step: { id: 'approve', type: 'human', kind: 'approve' }, state: 'waiting' },
      { step: { id: 'post', type: 'agent', prompt: 'post.md', write: true }, state: 'pending' },
      { step: { id: 'report', type: 'report' }, state: 'pending' }
    ],
    things: [
      markdownThing('daily-note', 'Daily note', 'Merged PR #41'),
      markdownThing('slack-post', 'Standup post', 'Yesterday: PR #41')
    ]
  })
}

/** CI report, waiting at its report; two sources ran at the same time. */
export function reportRun(): Run {
  return makeRun({
    routineId: 'ci',
    routineTitle: 'CI report',
    runId: '0800-bbbb',
    state: 'waiting',
    steps: [
      { step: { id: 'github', type: 'source', sources: ['github'] }, state: 'done' },
      { step: { id: 'buildkite', type: 'source', sources: ['buildkite'] }, state: 'reused' },
      { step: { id: 'summarize', type: 'agent', prompt: 'summarize.md' }, state: 'done' },
      { step: { id: 'report', type: 'report', show: ['summarize'] }, state: 'waiting' }
    ],
    parallel: [['github', 'buildkite']],
    report: {
      summary: 'smoke-e2e failed twice, then passed.',
      changes: [
        {
          stepId: 'summarize',
          what: 'Posted the CI summary',
          where: 'Slack #team-ci',
          link: 'https://slack.example/archives/1'
        }
      ],
      warnings: ['Step "summarize" can write but recorded no changes.'],
      shown: [{ stepId: 'summarize', text: '## Flaky jobs\n\n- smoke-e2e' }]
    }
  })
}

/** Review reminders, failed at its triage step. */
export function failedRun(): Run {
  return makeRun({
    routineId: 'reviews',
    routineTitle: 'Review reminders',
    runId: '0900-cccc',
    state: 'failed',
    steps: [
      { step: { id: 'prs', type: 'source', sources: ['github'] }, state: 'done' },
      {
        step: { id: 'triage', type: 'agent', prompt: 'triage.md' },
        state: 'failed',
        error: 'GitHub did not answer in time.'
      },
      { step: { id: 'report', type: 'report' }, state: 'pending' }
    ]
  })
}

/** Standup notes on an earlier day, done, with its retro gate waiting. */
export function retroRun(): Run {
  return makeRun({
    routineId: 'standup',
    routineTitle: 'Standup notes',
    runId: '0830-dddd',
    state: 'waiting',
    startedAt: '2026-11-04T08:30:00.000Z',
    steps: [
      { step: { id: 'draft', type: 'agent', prompt: 'draft.md' }, state: 'done' },
      { step: { id: 'report', type: 'report' }, state: 'done' },
      { step: { id: RETRO_STEP_ID, type: 'agent', prompt: 'retro.md' }, state: 'done' },
      { step: { id: RETRO_APPROVE_STEP_ID, type: 'human', kind: 'approve' }, state: 'waiting' }
    ],
    things: [
      Thing.parse({
        id: 'shorter-post',
        title: 'Keep the post under five lines',
        summary: 'You cut the post three times this week.',
        blocks: [{ id: 'prompt', type: 'markdown', text: 'Write at most five lines.' }],
        apply: { file: 'draft.md', fromBlock: 'prompt' }
      })
    ]
  })
}
