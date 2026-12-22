import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Run, RunRef } from '@shared/pipeline'
import { NavigationContext } from '@renderer/app/navigation'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { gateRun, makeRun, markdownThing, reportRun, routine } from '@renderer/test/runFixtures'
import { servePipeline } from '@renderer/test/servePipeline'
import { HistoryScreen } from './HistoryScreen'

const routines = [routine('standup', 'Standup notes', 'megaphone'), routine('ci', 'CI report')]
const NOW = new Date('2026-11-05T12:00:00.000Z')

/** A standup run from yesterday, done: I approved one thing and left a note on the report. */
function doneRun(): Run {
  return makeRun({
    routineId: 'standup',
    routineTitle: 'Standup notes',
    runId: '0830-zzzz',
    state: 'done',
    startedAt: '2026-11-04T08:30:00.000Z',
    steps: [
      { step: { id: 'draft', type: 'agent', prompt: 'draft.md' }, state: 'done' },
      { step: { id: 'approve', type: 'human', kind: 'approve' }, state: 'done' },
      { step: { id: 'post', type: 'agent', prompt: 'post.md', write: true }, state: 'done' },
      { step: { id: 'report', type: 'report' }, state: 'done' }
    ],
    approved: { approve: [markdownThing('slack-post', 'Standup post', 'Yesterday: PR #41')] },
    report: {
      summary: 'Posted the standup.',
      changes: [{ stepId: 'post', what: 'Posted the standup', where: 'Slack #team-app' }],
      warnings: [],
      shown: []
    },
    feedback: 'Shorter, please.'
  })
}

let fake: FakeDaybreak
const navigate = vi.fn()

beforeEach(() => {
  navigate.mockReset()
  fake = installFakeDaybreak({ 'pipeline:stepOutput': () => null })
  servePipeline(fake, [gateRun(), reportRun(), doneRun()], routines)
})

function History(): React.JSX.Element {
  const [selected, setSelected] = useState<RunRef>()
  return (
    <NavigationContext.Provider value={navigate}>
      <HistoryScreen
        routines={routines}
        find=""
        selected={selected}
        onSelect={setSelected}
        now={() => NOW}
      />
    </NavigationContext.Provider>
  )
}

describe('History', () => {
  it('lists runs per routine, newest first, with their state', async () => {
    render(<History />)

    const standup = await screen.findByRole('region', { name: 'Standup notes' })
    const rows = within(standup).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Waits for you'),
      expect.stringContaining('Done')
    ])
    expect(rows[1]).toHaveTextContent(/4 Nov|Nov 4/)
    expect(screen.getByRole('region', { name: 'CI report' })).toBeInTheDocument()
    expect(fake.calls('pipeline:list')).toEqual([{}])
  })

  it('puts each routine icon before its title, and # when it has none', async () => {
    render(<History />)

    const standup = await screen.findByRole('region', { name: 'Standup notes' })
    const iconOf = (region: HTMLElement): string | null | undefined =>
      within(region).getByRole('heading').querySelector('svg')?.getAttribute('data-icon')
    expect(iconOf(standup)).toBe('megaphone')
    expect(iconOf(screen.getByRole('region', { name: 'CI report' }))).toBe('default-routine')
  })

  it('shows the runs of one routine', async () => {
    render(<History />)
    await screen.findByRole('region', { name: 'CI report' })

    fireEvent.change(screen.getByLabelText('Routine'), { target: { value: 'standup' } })

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'CI report' })).not.toBeInTheDocument()
    )
    expect(fake.calls('pipeline:list').at(-1)).toEqual({ routineId: 'standup' })
  })

  it('opens a run read-only: its steps, what I approved, and the report with my note', async () => {
    render(<History />)
    const standup = await screen.findByRole('region', { name: 'Standup notes' })

    fireEvent.click(within(standup).getAllByRole('button')[1])

    const pane = screen.getByRole('region', { name: 'Run' })
    const bar = await within(pane).findByRole('list', { name: 'Steps' })
    expect(within(bar).getByRole('button', { name: 'approve: Done' })).toBeVisible()
    const approved = within(pane).getByRole('region', { name: 'Approved at approve' })
    expect(within(approved).getByRole('listitem', { name: 'Standup post' })).toBeVisible()
    expect(within(approved).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(pane).getByText('Posted the standup.')).toBeVisible()
    expect(within(pane).getByText('Shorter, please.')).toBeVisible()
    expect(within(pane).queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
    expect(within(pane).queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it('shows a waiting run without its gate buttons', async () => {
    render(<History />)
    const standup = await screen.findByRole('region', { name: 'Standup notes' })

    fireEvent.click(within(standup).getAllByRole('button')[0])

    const pane = screen.getByRole('region', { name: 'Run' })
    expect(await within(pane).findByRole('list', { name: 'Steps' })).toBeVisible()
    expect(within(pane).queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument()
  })

  it('opens a retro chat about the run I picked', async () => {
    render(<History />)
    const standup = await screen.findByRole('region', { name: 'Standup notes' })
    fireEvent.click(within(standup).getAllByRole('button')[1])

    const pane = screen.getByRole('region', { name: 'Run' })
    fireEvent.click(within(pane).getByRole('button', { name: 'Retro this run' }))

    const run = doneRun().ref
    expect(navigate).toHaveBeenCalledWith({
      id: 'builder',
      target: { kind: 'routine', id: 'standup', retro: { kind: 'run', run } }
    })
  })
})
