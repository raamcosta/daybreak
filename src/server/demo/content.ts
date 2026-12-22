import type { z } from 'zod'
import type { Change, RoutineDefinition, Thing } from '@shared/pipeline'

/** The demo's example sources, routines and run outputs. Made up; nothing here is real. */

export const TEAM_ACTIVITY = 'team-activity'
export const GITHUB_CI = 'github-ci'
export const BUILDKITE = 'buildkite'

export const STANDUP = 'standup-notes'
export const CI_REPORT = 'ci-report'
export const REMINDERS = 'review-reminders'

/** Text in a source's prompt that tells the fake `claude` which source runs. */
export const sourceMarker = (sourceId: string): string => `DEMO-SOURCE:${sourceId}`
/** Text in an agent step's prompt file that tells the fake `claude` which step runs. */
export const stepMarker = (routineId: string, stepId: string): string =>
  `DEMO-STEP:${routineId}/${stepId}`

interface SourceContent {
  frontmatter: string
  prompt: string
  /** What the source collects. */
  data: string
}

export const sources: Record<string, SourceContent> = {
  [TEAM_ACTIVITY]: {
    frontmatter: `title: Team activity
description: Yesterday's pull requests and reviews for my team.
icon: git-pull-request
reuse: period
tools: ["mcp__github__search_pull_requests"]`,
    prompt: "List yesterday's pull requests and reviews for the team.",
    data: `# Team activity

- PR #41 "Faster app start" merged
- PR #44 "Retry failed uploads" waits for review (2 days)
- PR #45 "Dark mode for popups" waits for review
- I reviewed PR #39
`
  },
  [GITHUB_CI]: {
    frontmatter: `title: GitHub CI
description: Yesterday's workflow runs on main.
icon: workflow
tools: ["mcp__github__list_workflow_runs"]`,
    prompt: "List yesterday's workflow runs on main, with the failed jobs.",
    data: `# GitHub CI

- main: 14 runs, 2 failed
- Failed job: \`smoke-e2e\` (twice), then passed with no change
`
  },
  [BUILDKITE]: {
    frontmatter: `title: Buildkite
description: The nightly builds.
reuse: period
tools: ["mcp__buildkite__list_builds"]`,
    prompt: 'List the nightly builds and their results.',
    data: `# Buildkite

- nightly: passed in 41 min
`
  }
}

export function sourceMd(sourceId: string): string {
  const source = sources[sourceId]
  return `---\n${source.frontmatter}\n---\n${sourceMarker(sourceId)} ${source.prompt}\n`
}

const WORKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'] as const

export interface RoutineContent {
  definition: z.input<typeof RoutineDefinition>
  /** Prompt and script files, by their path in the routine folder. */
  files: Record<string, string>
}

const DRAFT_PROMPT = `${stepMarker(STANDUP, 'draft')} Draft my daily note and my standup post from the team activity.\n`

export const routines: Record<string, RoutineContent> = {
  [STANDUP]: {
    definition: {
      title: 'Standup notes',
      description: 'Writes my daily note and posts my standup update.',
      icon: 'megaphone',
      schedule: { days: [...WORKDAYS], time: '08:30' },
      retro: 'weekly',
      steps: [
        { id: 'activity', type: 'source', sources: [TEAM_ACTIVITY] },
        {
          id: 'draft',
          type: 'agent',
          prompt: 'draft.md',
          inputs: ['activity'],
          ask: 'Draft "What I did" and a short standup post.'
        },
        { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
        {
          id: 'post',
          type: 'agent',
          prompt: 'post.md',
          write: true,
          inputs: ['approve'],
          ask: 'Write the note and post the update, exactly as approved.'
        },
        { id: 'report', type: 'report', focus: 'What I posted and where.' }
      ]
    },
    files: {
      'draft.md': DRAFT_PROMPT,
      'post.md': `${stepMarker(STANDUP, 'post')} Write the approved note to my daily note and post the approved update to #team-app.\n`
    }
  },
  [CI_REPORT]: {
    definition: {
      title: 'CI report',
      description: "Sums up yesterday's CI and files a ticket for flaky jobs.",
      icon: 'chart-line',
      schedule: { days: [...WORKDAYS], time: '08:00' },
      steps: [
        {
          parallel: [
            { id: 'github', type: 'source', sources: [GITHUB_CI] },
            { id: 'buildkite', type: 'source', sources: [BUILDKITE] }
          ]
        },
        {
          id: 'summarize',
          type: 'agent',
          prompt: 'summarize.md',
          inputs: ['github', 'buildkite']
        },
        {
          id: 'file-ticket',
          type: 'agent',
          prompt: 'file-ticket.md',
          write: true,
          inputs: ['summarize']
        },
        { id: 'post-status', type: 'script', run: 'post-status.sh', write: true },
        { id: 'report', type: 'report', show: ['summarize'] }
      ]
    },
    files: {
      'summarize.md': `${stepMarker(CI_REPORT, 'summarize')} Sum up the CI runs: which jobs failed, and which look flaky.\n`,
      'file-ticket.md': `${stepMarker(CI_REPORT, 'file-ticket')} File a Jira ticket for each flaky job, unless one is open already.\n`,
      // Changes nothing, so the report shows its "recorded no changes" warning.
      'post-status.sh': `#!/bin/sh
printf '{ "changes": [] }\\n' > "$DAYBREAK_OUT/changes.json"
echo "CI is green apart from one flaky job, so there was no status to post."
`
    }
  },
  [REMINDERS]: {
    definition: {
      title: 'Review reminders',
      description: 'Pull requests that wait for my review.',
      schedule: { days: [...WORKDAYS], time: '09:00' },
      steps: [
        { id: 'prs', type: 'source', sources: [TEAM_ACTIVITY] },
        { id: 'triage', type: 'agent', prompt: 'triage.md', inputs: ['prs'] },
        { id: 'report', type: 'report', show: ['triage'] }
      ]
    },
    files: {
      'triage.md': `${stepMarker(REMINDERS, 'triage')} List the pull requests that wait for my review, oldest first.\n`
    }
  }
}

// ---------- Step outputs ----------

type ThingInput = z.input<typeof Thing>

export function standupThings(): ThingInput[] {
  return [
    {
      id: 'daily-note',
      title: 'Daily note: What I did',
      summary: 'Fill "What I did" in today\'s note.',
      blocks: [
        {
          id: 'what-i-did',
          type: 'markdown',
          label: 'What I did',
          text: '- Merged PR #41 "Faster app start"\n- Reviewed PR #39\n- Looked into the flaky `smoke-e2e` job',
          original: ''
        }
      ]
    },
    {
      id: 'standup-post',
      title: 'Standup post in #team-app',
      summary: 'A short update for the team channel.',
      blocks: [
        {
          id: 'post',
          type: 'markdown',
          label: 'Post',
          text: 'Yesterday: merged the app start speed-up.\nToday: review #44 and #45, then fix the flaky e2e job.\nBlockers: none.'
        }
      ]
    }
  ]
}

export function retroThings(): ThingInput[] {
  return [
    {
      id: 'shorter-post',
      title: 'Keep the standup post under five lines',
      summary: 'You cut the post down three times this week.',
      status: 'warning',
      blocks: [
        {
          id: 'new-text',
          type: 'markdown',
          label: 'New draft.md',
          text: `${DRAFT_PROMPT}\nKeep the post under five lines: Yesterday, Today, Blockers.\n`,
          original: DRAFT_PROMPT
        }
      ],
      apply: { file: 'draft.md', fromBlock: 'new-text' }
    }
  ]
}

export const standupChanges: Change[] = [
  {
    what: 'Wrote "What I did"',
    where: 'Notes: Dailies/November/daily.md',
    link: 'https://notes.example/daily'
  },
  {
    what: 'Posted the standup update',
    where: 'Slack #team-app',
    link: 'https://slack.example/archives/2'
  }
]

export const ciChanges: Change[] = [
  {
    what: 'Opened a ticket for the flaky smoke-e2e job',
    where: 'Jira ABC-812',
    link: 'https://jira.example/browse/ABC-812'
  },
  {
    what: 'Added the "flaky" label',
    where: 'GitHub: smoke-e2e workflow',
    link: 'https://github.com/example/app/actions/workflows/smoke-e2e.yml'
  }
]

/** `output.md` of each agent step, by `<routineId>/<stepId>`, and of the retro. */
export const outputs: Record<string, string> = {
  [`${STANDUP}/draft`]: 'Drafted the daily note and the standup post from yesterday.\n',
  [`${STANDUP}/post`]: 'Wrote the note and posted the update in #team-app.\n',
  [`${CI_REPORT}/summarize`]:
    '## Flaky jobs\n\n| Job | Fails | Last good |\n| --- | --- | --- |\n| smoke-e2e | 2 | 07:40 |\n| lint | 0 | 07:12 |\n',
  [`${CI_REPORT}/file-ticket`]: 'Opened ABC-812 for smoke-e2e and labelled the workflow.\n',
  [`${REMINDERS}/triage`]:
    '- [#44 Retry failed uploads](https://github.com/example/app/pull/44): waits 2 days\n- [#45 Dark mode for popups](https://github.com/example/app/pull/45): waits 1 day\n',
  retro:
    '- You shortened the standup post in three runs this week.\n- Proposed one change to `draft.md`.\n'
}

/** The report summary of each routine. */
export const summaries: Record<string, string> = {
  [STANDUP]: 'Wrote "What I did" in the daily note and posted the standup in #team-app.',
  [CI_REPORT]:
    'smoke-e2e failed twice on main, then passed with no change, so it is flaky. ABC-812 tracks it.',
  [REMINDERS]: 'Two pull requests wait for your review; #44 has waited two days.'
}
