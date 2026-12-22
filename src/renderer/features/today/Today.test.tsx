import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Run } from '@shared/pipeline'
import type { RunsStatus } from '@shared/runs'
import { App } from '@renderer/App'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import {
  failedRun,
  gateRun,
  makeRun,
  markdownThing,
  reportRun,
  retroRun,
  routine
} from '@renderer/test/runFixtures'
import { servePipeline } from '@renderer/test/servePipeline'

const emptyQueue: RunsStatus = { running: [], queued: [], maxConcurrent: 2, recent: [] }
const routines = [
  routine('standup', 'Standup notes', 'megaphone'),
  routine('ci', 'CI report'),
  routine('reviews', 'Review reminders')
]

let fake: FakeDaybreak

beforeEach(() => {
  fake = installFakeDaybreak({
    'app:getVersion': () => '1.2.3',
    'runs:status': () => emptyQueue,
    'shell:openExternal': () => undefined,
    'pipeline:stepOutput': () => null,
    'pipeline:focusStep': () => undefined
  })
})

function serve(runs: Run[]): void {
  servePipeline(fake, runs, routines)
}

/** The app opens on the Board; these tests start on Today. */
function renderToday(): void {
  render(<App />)
  const rail = screen.getByRole('navigation', { name: 'Screens' })
  fireEvent.click(within(rail).getByRole('button', { name: 'Today' }))
}

const runPane = (): HTMLElement => screen.getByRole('region', { name: 'Run' })

async function open(name: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name }))
  return runPane()
}

describe('Today', () => {
  it('offers to create the first routine and opens the builder', async () => {
    servePipeline(fake, [], [])
    renderToday()

    fireEvent.click(await screen.findByRole('button', { name: 'Create your first routine' }))

    expect(screen.getByRole('region', { name: 'Builder' })).toBeInTheDocument()
  })

  it('lists one row for each step that waits for me, and failed runs with their error', async () => {
    serve([gateRun(), reportRun(), failedRun()])
    renderToday()

    const waiting = await screen.findByRole('region', { name: 'Waits for you' })
    expect(
      within(waiting).getByRole('button', { name: 'Standup notes: Waits for approval' })
    ).toHaveTextContent('2 things to approve')
    expect(
      within(waiting).getByRole('button', { name: 'CI report: Report ready' })
    ).toHaveTextContent('smoke-e2e failed twice, then passed.')
    const failed = screen.getByRole('region', { name: 'Failed and running' })
    expect(
      within(failed).getByRole('button', { name: 'Review reminders: Failed at triage' })
    ).toHaveTextContent('GitHub did not answer in time.')

    expect(fake.calls('pipeline:list')).toContainEqual({
      states: ['waiting', 'failed', 'running']
    })
    const sidebar = screen.getByRole('navigation', { name: 'Routines' })
    expect(within(sidebar).getByRole('button', { name: 'Today, 2 waiting' })).toBeInTheDocument()
    expect(
      within(sidebar).getByRole('button', { name: 'Review reminders, a run failed' })
    ).toBeInTheDocument()
  })

  it('lists the routine that ran last first, and routines that never ran last, by title', async () => {
    serve([])
    fake.answer('pipeline:routinesByLastRun', () => ['reviews', 'standup'])
    renderToday()

    const sidebar = await screen.findByRole('navigation', { name: 'Routines' })
    await waitFor(() =>
      expect(
        within(sidebar)
          .getAllByRole('button')
          .map((button) => button.textContent)
          .filter((text) => routines.some((r) => r.definition.title === text))
      ).toEqual(['Review reminders', 'Standup notes', 'CI report'])
    )
  })

  it('shows each routine icon in the sidebar, the run rows and the run pane, and # for the rest', async () => {
    serve([gateRun(), failedRun()])
    renderToday()

    const sidebar = await screen.findByRole('navigation', { name: 'Routines' })
    const iconOf = (name: string | RegExp): string | null | undefined =>
      within(sidebar).getByRole('button', { name }).querySelector('svg')?.getAttribute('data-icon')
    await waitFor(() => expect(iconOf('Standup notes, 1 waiting')).toBe('megaphone'))
    expect(iconOf('CI report')).toBe('default-routine')
    expect(iconOf('Review reminders, a run failed')).toBe('default-routine')

    // A run row keeps its state icon first, then the routine's icon before its title.
    const rowIcons = (name: string): (string | null)[] =>
      [...screen.getByRole('button', { name }).querySelectorAll('svg')].map((svg) =>
        svg.getAttribute('data-icon')
      )
    expect(rowIcons('Standup notes: Waits for approval')[1]).toBe('megaphone')
    expect(rowIcons('Review reminders: Failed at triage')[1]).toBe('default-routine')

    const pane = await open('Standup notes: Waits for approval')
    expect((await within(pane).findByText('Standup notes')).previousElementSibling).toHaveAttribute(
      'data-icon',
      'megaphone'
    )

    // A new pick in the builder shows without waiting for a run to change.
    servePipeline(
      fake,
      [gateRun(), failedRun()],
      [
        routine('standup', 'Standup notes', 'megaphone'),
        routine('ci', 'CI report', 'chart-line'),
        routine('reviews', 'Review reminders')
      ]
    )
    fake.emit('builder:definitionsChanged', {})
    await waitFor(() => expect(iconOf('CI report')).toBe('chart-line'))
  })

  it('reloads when main says runs changed', async () => {
    const runs = [gateRun()]
    serve(runs)
    renderToday()
    await screen.findByRole('button', { name: 'Standup notes: Waits for approval' })

    runs.push(reportRun())
    fake.emit('pipeline:changed', { refs: [] })

    expect(await screen.findByRole('button', { name: 'CI report: Report ready' })).toBeVisible()
  })

  it('approves only the checked things, with my edits', async () => {
    const run = gateRun()
    serve([run])
    renderToday()

    const pane = await open('Standup notes: Waits for approval')
    const note = await within(pane).findByRole('listitem', { name: 'Daily note' })
    fireEvent.click(within(note).getByRole('tab', { name: 'Edit' }))
    fireEvent.change(within(note).getByLabelText('Edit Text'), {
      target: { value: 'Merged PR #41 and #42' }
    })
    const post = within(pane).getByRole('listitem', { name: 'Standup post' })
    fireEvent.click(within(post).getByRole('checkbox'))
    fireEvent.click(within(pane).getByRole('button', { name: 'Approve 1 selected' }))

    await waitFor(() => expect(fake.calls('pipeline:approve')).toHaveLength(1))
    const original = markdownThing('daily-note', 'Daily note', 'Merged PR #41')
    expect(fake.calls('pipeline:approve')[0]).toEqual({
      ref: run.ref,
      stepId: 'approve',
      things: [
        {
          ...original,
          blocks: [{ ...original.blocks[0], text: 'Merged PR #41 and #42' }]
        }
      ]
    })
  })

  it('approves none and says it goes on to the report', async () => {
    const run = gateRun()
    serve([run])
    renderToday()

    const pane = await open('Standup notes: Waits for approval')
    for (const box of await within(pane).findAllByRole('checkbox')) fireEvent.click(box)
    fireEvent.click(within(pane).getByRole('button', { name: 'Approve none, go to report' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:approve')).toEqual([
        { ref: run.ref, stepId: 'approve', things: [] }
      ])
    )
  })

  it('shows the report and sends Done with my note', async () => {
    const run = reportRun()
    serve([run])
    renderToday()

    const pane = await open('CI report: Report ready')
    const report = await within(pane).findByRole('region', { name: 'Report' })
    expect(within(report).getByText('smoke-e2e failed twice, then passed.')).toBeVisible()
    const changes = within(report).getByRole('region', { name: 'What changed' })
    const change = within(changes).getByRole('listitem', { name: 'Posted the CI summary' })
    expect(change).toHaveTextContent('Slack #team-ci')
    fireEvent.click(within(change).getByRole('button', { name: 'Open' }))
    expect(fake.calls('shell:openExternal')).toEqual(['https://slack.example/archives/1'])
    expect(within(report).getByRole('list', { name: 'Warnings' })).toHaveTextContent(
      'can write but recorded no changes'
    )
    expect(within(report).getByRole('region', { name: 'Output of summarize' })).toHaveTextContent(
      'Flaky jobs'
    )

    fireEvent.change(within(report).getByLabelText('What could be better?'), {
      target: { value: '  Put the flaky jobs first.  ' }
    })
    fireEvent.click(within(report).getByRole('button', { name: 'Done' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:done')).toEqual([
        { ref: run.ref, feedback: 'Put the flaky jobs first.' }
      ])
    )
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Run' })).not.toBeInTheDocument()
    )
  })

  it('dismisses a report, and says when a run changed nothing', async () => {
    const run = reportRun()
    run.report = { summary: 'Nothing new.', changes: [], warnings: [], shown: [] }
    serve([run])
    renderToday()

    const pane = await open('CI report: Report ready')
    expect(await within(pane).findByText('No changes.')).toBeVisible()
    fireEvent.click(within(pane).getByRole('button', { name: 'Dismiss' }))

    await waitFor(() => expect(fake.calls('pipeline:dismiss')).toEqual([run.ref]))
    expect(fake.calls('pipeline:done')).toEqual([])
  })

  it('shows the summary as markdown in the report, and as plain text in the list', async () => {
    const run = reportRun()
    run.report = {
      summary: '**Escalate:** the deploy failed.\n\n- **Build:** `main` did not move.',
      changes: [],
      warnings: [],
      shown: []
    }
    serve([run])
    renderToday()

    const row = await screen.findByRole('button', { name: 'CI report: Report ready' })
    expect(row).toHaveTextContent('Escalate: the deploy failed. Build: main did not move.')
    expect(row).not.toHaveTextContent('**')

    const pane = await open('CI report: Report ready')
    const report = await within(pane).findByRole('region', { name: 'Report' })
    expect(within(report).getByText('Escalate:').tagName).toBe('STRONG')
    expect(within(report).getByRole('listitem')).toHaveTextContent('Build: main did not move.')
  })

  it('shows a failed step with its error and retries from it', async () => {
    const run = failedRun()
    serve([run])
    renderToday()

    const pane = await open('Review reminders: Failed at triage')
    const failure = await within(pane).findByRole('region', { name: 'triage failed' })
    expect(failure).toHaveTextContent('GitHub did not answer in time.')
    fireEvent.click(within(failure).getByRole('button', { name: 'Retry from this step' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:retryFrom')).toEqual([{ ref: run.ref, stepId: 'triage' }])
    )
  })

  it('shows each step with its state, parallel steps together, and a step output on click', async () => {
    const run = reportRun()
    serve([run])
    fake.answer('pipeline:stepOutput', ({ stepId }) =>
      stepId === 'summarize' ? '# Summary\n\nTwo flaky jobs.' : null
    )
    renderToday()

    const pane = await open('CI report: Report ready')
    const bar = await within(pane).findByRole('list', { name: 'Steps' })
    const together = within(bar).getByRole('group', { name: 'At the same time' })
    expect(within(together).getByRole('button', { name: 'github: Done' })).toBeVisible()
    expect(
      within(together).getByRole('button', { name: 'buildkite: Used saved data' })
    ).toBeVisible()
    expect(within(bar).getByRole('button', { name: 'Report: Waits for you' })).toBeVisible()

    fireEvent.click(within(bar).getByRole('button', { name: 'summarize: Done' }))
    const output = await within(pane).findByRole('region', { name: 'Step output: summarize' })
    expect(await within(output).findByText('Two flaky jobs.')).toBeVisible()
    expect(fake.calls('pipeline:stepOutput')).toEqual([{ ref: run.ref, stepId: 'summarize' }])

    fireEvent.click(within(bar).getByRole('button', { name: 'github: Done' }))
    expect(await within(pane).findByText('This step has no output.')).toBeVisible()
  })

  it('shows an interactive step running in herdr and goes to its tab', async () => {
    const run = makeRun({
      routineId: 'standup',
      routineTitle: 'Standup notes',
      runId: '0830-eeee',
      state: 'running',
      steps: [
        {
          step: { id: 'post', type: 'agent', prompt: 'post.md', write: true, mode: 'interactive' },
          state: 'running',
          interactive: { tabLabel: 'standup post' }
        },
        { step: { id: 'report', type: 'report' }, state: 'pending' }
      ]
    })
    serve([run])
    renderToday()

    const pane = await open('Standup notes: Running post')
    expect(await within(pane).findByRole('status')).toHaveTextContent(
      "post: running in herdr tab 'standup post'"
    )
    fireEvent.click(within(pane).getByRole('button', { name: 'Go to the tab' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:focusStep')).toEqual([{ ref: run.ref, stepId: 'post' }])
    )
  })

  it('shows retro proposals with the file they change', async () => {
    const run = retroRun()
    serve([run])
    renderToday()

    const pane = await open('Standup notes: Retro proposals to approve')
    const proposal = await within(pane).findByRole('listitem', {
      name: 'Keep the post under five lines'
    })
    expect(proposal).toHaveTextContent('Changes draft.md')
    fireEvent.click(within(proposal).getByRole('checkbox'))
    // The retro gate comes after the report, so approving none just ends it.
    fireEvent.click(within(pane).getByRole('button', { name: 'Approve none' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:approve')).toEqual([
        { ref: run.ref, stepId: 'retro-approve', things: [] }
      ])
    )
  })

  it('runs a routine now, with fresh data, and opens the new run', async () => {
    const started = makeRun({
      routineId: 'ci',
      routineTitle: 'CI report',
      runId: '1000-ffff',
      state: 'running',
      steps: [{ step: { id: 'github', type: 'source', sources: ['github'] }, state: 'running' }]
    })
    serve([started])
    fake.answer('pipeline:start', () => started.ref)
    renderToday()

    const sidebar = await screen.findByRole('navigation', { name: 'Routines' })
    fireEvent.click(within(sidebar).getByRole('button', { name: 'CI report' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Get fresh data' }))
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))

    await waitFor(() =>
      expect(fake.calls('pipeline:start')).toEqual([{ routineId: 'ci', fresh: true }])
    )
    expect(await within(runPane()).findByText('Running github…')).toBeVisible()
  })

  it('filters rows with Find', async () => {
    serve([gateRun(), reportRun(), failedRun()])
    renderToday()
    await screen.findByRole('button', { name: 'CI report: Report ready' })

    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'smoke' } })

    expect(screen.getByRole('button', { name: 'CI report: Report ready' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Standup notes: Waits for approval' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review reminders: Failed at triage' })).toBeNull()
  })
})
