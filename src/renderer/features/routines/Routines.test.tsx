import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { RoutineEntry } from '@shared/builder'
import type { Weekday } from '@shared/model'
import { RoutineDefinition, SourceDefinition, type Run } from '@shared/pipeline'
import { NavigationContext } from '@renderer/app/navigation'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { makeRun } from '@renderer/test/runFixtures'
import { RoutinesScreen } from './RoutinesScreen'
import { scheduleText, whenText } from './scheduleText'

function routine(id: string, definition: Partial<z.input<typeof RoutineDefinition>>): RoutineEntry {
  return {
    id,
    definition: RoutineDefinition.parse({
      title: id,
      description: `${id} description`,
      schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '08:00' },
      steps: [{ id: 'report', type: 'report' }],
      ...definition
    }),
    dir: `/routines/routines/${id}`,
    hash: `${id}-1`
  }
}

let fake: FakeDaybreak
let routines: RoutineEntry[]
const navigate = vi.fn()

beforeEach(() => {
  navigate.mockReset()
  routines = [
    routine('journal', {
      title: 'Journal',
      icon: 'notebook-pen',
      retro: 'weekly',
      steps: [
        {
          parallel: [
            { id: 'activity', type: 'source', sources: ['github', 'slack'] },
            { id: 'count', type: 'script', run: 'count.sh' }
          ]
        },
        { id: 'draft', type: 'agent', prompt: 'draft.md', inputs: ['activity'] },
        { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
        {
          id: 'write',
          type: 'agent',
          prompt: 'write.md',
          write: true,
          mode: 'interactive',
          inputs: ['approve']
        },
        { id: 'report', type: 'report', focus: 'What I wrote' }
      ]
    }),
    routine('weekly', {
      title: 'Weekly review',
      schedule: { days: ['fri'], time: '16:00' },
      paused: true
    })
  ]
  fake = installFakeDaybreak({
    'builder:definitions': () => ({
      routines: {
        entries: routines,
        errors: [{ id: 'broken', dir: '/routines/routines/broken', error: 'steps: expected array' }]
      },
      sources: {
        entries: [
          {
            id: 'github',
            definition: SourceDefinition.parse({
              title: 'GitHub',
              description: 'My PRs',
              period: 'day',
              tools: []
            }),
            dir: '/routines/sources/github',
            hash: 'github-1'
          }
        ],
        errors: []
      },
      unsaved: []
    }),
    'scheduler:status': () => ({
      routines: {
        journal: { lastPeriod: '2026-11-05', nextRunAt: new Date(2026, 10, 6, 8).toISOString() },
        weekly: {}
      }
    }),
    'pipeline:start': () => ({ date: '2026-11-06', routineId: 'journal', runId: '0930-a1b2' }),
    'pipeline:replacedAtGate': () => 0,
    'routines:setPaused': ({ routineId, paused }) => {
      routines = routines.map((r) =>
        r.id === routineId ? { ...r, definition: { ...r.definition, paused } } : r
      )
    }
  })
})

function renderScreen(): void {
  render(
    <NavigationContext.Provider value={navigate}>
      <RoutinesScreen now={() => new Date(2026, 10, 5, 12)} />
    </NavigationContext.Provider>
  )
}

async function openRoutine(name: string): Promise<HTMLElement> {
  const grid = await screen.findByRole('list', { name: 'Routine list' })
  fireEvent.click(within(grid).getByRole('button', { name }))
  return screen.findByRole('region', { name })
}

describe('Routines', () => {
  it('shows a card for each routine with its schedule, state and last run', async () => {
    renderScreen()

    const grid = await screen.findByRole('list', { name: 'Routine list' })
    const cards = within(grid).getAllByRole('button')
    expect(cards.map((card) => card.textContent)).toEqual([
      expect.stringContaining('Journal'),
      expect.stringContaining('Weekly review'),
      // The broken routine's Edit button.
      'Edit'
    ])
    const journal = within(grid).getByRole('button', { name: 'Journal' })
    expect(journal).toHaveAccessibleDescription('Weekdays at 08:00Last run 2026-11-05')
    const weekly = within(grid).getByRole('button', { name: 'Weekly review' })
    expect(weekly).toHaveTextContent('Paused')
    expect(weekly).toHaveAccessibleDescription('Fri at 16:00Never run')
    expect(screen.getByText('2 routines')).toBeInTheDocument()
  })

  it('shows the icon each routine picked, and # for the rest', async () => {
    renderScreen()

    const grid = await screen.findByRole('list', { name: 'Routine list' })
    const iconOf = (name: string): string | null | undefined =>
      within(grid).getByRole('button', { name }).querySelector('svg')?.getAttribute('data-icon')
    expect(iconOf('Journal')).toBe('notebook-pen')
    expect(iconOf('Weekly review')).toBe('default-routine')

    const journal = await openRoutine('Journal')
    expect(
      within(journal).getByRole('heading', { name: 'Journal' }).previousElementSibling
    ).toHaveAttribute('data-icon', 'notebook-pen')
  })

  it('opens a routine with its schedule, retro, last and next run and a graph of its steps', async () => {
    renderScreen()
    const journal = await openRoutine('Journal')

    expect(within(journal).getByRole('button', { name: 'Back to routines' })).toHaveFocus()
    expect(within(journal).getByText('journal description')).toBeInTheDocument()
    expect(within(journal).getByText('Weekdays at 08:00')).toBeInTheDocument()
    expect(within(journal).getByText('Weekly')).toBeInTheDocument()
    expect(within(journal).getByText('2026-11-05')).toBeInTheDocument()
    expect(within(journal).getByText(/^Tomorrow/)).toBeInTheDocument()

    const graph = within(journal).getByRole('list', { name: 'Step graph' })
    expect(
      within(graph).getByRole('group', { name: 'Run at the same time: activity, count' })
    ).toHaveTextContent('activity2 sourcescountcount.sh')
    expect(graph).toHaveTextContent('draftAgent')
    expect(graph).toHaveTextContent('approveWaits for you')
    expect(graph).toHaveTextContent('writeAgent · can write · interactive')
    expect(graph).toHaveTextContent('reportSums up the run')
    expect(screen.queryByRole('list', { name: 'Routine list' })).not.toBeInTheDocument()
  })

  it('shows the steps read-only: nothing to add, remove or select', async () => {
    renderScreen()
    const journal = await openRoutine('Journal')

    const graph = within(journal).getByRole('list', { name: 'Step graph' })
    expect(within(graph).queryAllByRole('button')).toEqual([])
    expect(within(graph).queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('goes back to the grid with Back or Escape, with the focus on the card', async () => {
    renderScreen()
    let journal = await openRoutine('Journal')

    fireEvent.click(within(journal).getByRole('button', { name: 'Back to routines' }))
    const grid = await screen.findByRole('list', { name: 'Routine list' })
    expect(within(grid).getByRole('button', { name: 'Journal' })).toHaveFocus()
    expect(screen.queryByRole('region', { name: 'Journal' })).not.toBeInTheDocument()

    journal = await openRoutine('Journal')
    fireEvent.keyDown(within(journal).getByRole('button', { name: 'Run now' }), {
      key: 'Escape'
    })
    expect(await screen.findByRole('list', { name: 'Routine list' })).toBeInTheDocument()
  })

  it('shows the paused state and "Never" in a paused routine that never ran', async () => {
    renderScreen()
    const weekly = await openRoutine('Weekly review')

    expect(within(weekly).getAllByText('Paused')).toHaveLength(2)
    expect(within(weekly).getByText('Fri at 16:00')).toBeInTheDocument()
    expect(within(weekly).getByText('Never')).toBeInTheDocument()
  })

  it('shows routines that cannot be read, with their error and an Edit button', async () => {
    renderScreen()

    const broken = await screen.findByRole('region', { name: "broken can't be read" })
    expect(within(broken).getByText('steps: expected array')).toBeInTheDocument()
    fireEvent.click(within(broken).getByRole('button', { name: 'Edit broken' }))
    expect(navigate).toHaveBeenCalledWith({
      id: 'builder',
      target: { kind: 'routine', id: 'broken' }
    })
  })

  it('starts a new routine from the grid', async () => {
    renderScreen()
    await screen.findByRole('list', { name: 'Routine list' })

    fireEvent.click(screen.getByRole('button', { name: 'New routine' }))
    expect(navigate).toHaveBeenLastCalledWith({ id: 'builder', target: { kind: 'routine' } })
  })

  it('shows the first-routine empty state when there are no routines', async () => {
    routines = []
    fake.answer('builder:definitions', () => ({
      routines: { entries: [], errors: [] },
      sources: { entries: [], errors: [] },
      unsaved: []
    }))
    renderScreen()

    fireEvent.click(await screen.findByRole('button', { name: 'Create your first routine' }))
    expect(navigate).toHaveBeenLastCalledWith({ id: 'builder', target: { kind: 'routine' } })
    expect(screen.queryByRole('list', { name: 'Routine list' })).not.toBeInTheDocument()
  })

  it('runs, pauses, resumes and edits a routine', async () => {
    renderScreen()
    const journal = await openRoutine('Journal')

    fireEvent.click(within(journal).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(fake.calls('pipeline:start')).toEqual([{ routineId: 'journal' }]))

    fireEvent.click(within(journal).getByRole('button', { name: 'Pause' }))
    await within(journal).findByRole('button', { name: 'Resume' })
    expect(fake.calls('routines:setPaused')).toEqual([{ routineId: 'journal', paused: true }])

    fireEvent.click(within(journal).getByRole('button', { name: 'Edit' }))
    expect(navigate).toHaveBeenLastCalledWith({
      id: 'builder',
      target: { kind: 'routine', id: 'journal' }
    })

    fireEvent.click(within(journal).getByRole('button', { name: 'Back to routines' }))
    const weekly = await openRoutine('Weekly review')
    fireEvent.click(within(weekly).getByRole('button', { name: 'Resume' }))
    await waitFor(() =>
      expect(fake.calls('routines:setPaused')).toContainEqual({
        routineId: 'weekly',
        paused: false
      })
    )
  })

  it('shows a routine I am editing, and waits for me when a run is held back', async () => {
    let held = false
    fake.answer('scheduler:status', () => ({
      routines: {
        journal: held
          ? { editing: true, held: true }
          : { editing: true, nextRunAt: new Date(2026, 10, 6, 8).toISOString() },
        weekly: {}
      }
    }))
    renderScreen()
    const grid = await screen.findByRole('list', { name: 'Routine list' })
    expect(within(grid).getByRole('button', { name: 'Journal' })).toHaveTextContent('Being edited')
    const journal = await openRoutine('Journal')
    expect(within(journal).getByText('Being edited')).toBeInTheDocument()
    expect(within(journal).getByText(/^Tomorrow/)).toBeInTheDocument()

    held = true
    fake.emit('builder:definitionsChanged', {})

    expect(
      await within(journal).findByText('Waiting: save or discard your changes in the builder')
    ).toBeInTheDocument()
    expect(within(journal).queryByText(/^Tomorrow/)).not.toBeInTheDocument()
  })

  it('shows a monthly schedule on its card and in the routine', async () => {
    routines.push(
      routine('invoices', {
        title: 'Invoices',
        schedule: { monthDays: [1, 15], time: '08:00' }
      })
    )
    fake.answer('scheduler:status', () => ({
      routines: {
        invoices: { nextRunAt: new Date(2026, 10, 15, 8).toISOString() }
      }
    }))
    renderScreen()

    const grid = await screen.findByRole('list', { name: 'Routine list' })
    expect(within(grid).getByRole('button', { name: 'Invoices' })).toHaveAccessibleDescription(
      'Monthly on the 1st and 15th at 08:00Never run'
    )
    const invoices = await openRoutine('Invoices')
    expect(within(invoices).getByText('Monthly on the 1st and 15th at 08:00')).toBeInTheDocument()
    const next = new Date(2026, 10, 15, 8).toISOString()
    expect(
      within(invoices).getByText(whenText(next, new Date(2026, 10, 5, 12)))
    ).toBeInTheDocument()
  })

  it('says the schedule in words', () => {
    const at = (days: Weekday[]): string => scheduleText({ schedule: { days, time: '07:30' } })
    expect(at(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])).toBe('Every day at 07:30')
    expect(at(['sun', 'sat'])).toBe('Weekends at 07:30')
    expect(at(['wed', 'mon'])).toBe('Mon, Wed at 07:30')
  })

  it('says a monthly schedule in words', () => {
    const at = (monthDays: number[], time = '09:00'): string =>
      scheduleText({ schedule: { monthDays, time } })
    expect(at([5])).toBe('Monthly on the 5th at 09:00')
    expect(at([15, 1], '08:00')).toBe('Monthly on the 1st and 15th at 08:00')
    expect(at([2, 3, 31])).toBe('Monthly on the 2nd, 3rd and 31st at 09:00')
    expect(at([11, 12, 13, 21, 22])).toBe('Monthly on the 11th, 12th, 13th, 21st and 22nd at 09:00')
  })

  it('asks which days a retro looks at, from the last retro to today, then opens it', async () => {
    const run = (runId: string, forDate: string, retro: 'done' | 'skipped' | 'none'): Run => {
      const made = makeRun({
        routineId: 'journal',
        routineTitle: 'Journal',
        runId,
        state: 'done',
        steps: [{ step: { id: 'report', type: 'report' }, state: 'done' }]
      })
      const steps =
        retro === 'none' ? made.file.steps : { ...made.file.steps, retro: { state: retro } }
      return { ...made, file: { ...made.file, forDate, retro: retro !== 'none', steps } }
    }
    fake.answer('pipeline:list', () => ({
      entries: [
        run('0800-cccc', '2026-11-05', 'skipped'),
        run('0800-bbbb', '2026-11-03', 'done'),
        run('0800-aaaa', '2026-11-01', 'none')
      ],
      errors: []
    }))
    renderScreen()

    const journal = await openRoutine('Journal')
    fireEvent.click(within(journal).getByRole('button', { name: 'Retro…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Retro of Journal' })
    // The retro of 5 Nov was dismissed, so the last one that ran is from 3 Nov.
    await waitFor(() => expect(within(dialog).getByLabelText('From')).toHaveValue('2026-11-03'))
    expect(within(dialog).getByLabelText('To')).toHaveValue('2026-11-05')
    expect(dialog).toHaveTextContent('2 runs on these days.')
    expect(fake.calls('pipeline:list')).toEqual([{ routineId: 'journal' }])

    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '2026-11-04' } })
    expect(dialog).toHaveTextContent('1 run on these days.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start the retro' }))

    expect(navigate).toHaveBeenCalledWith({
      id: 'builder',
      target: {
        kind: 'routine',
        id: 'journal',
        retro: { kind: 'period', from: '2026-11-04', to: '2026-11-05' }
      }
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('cannot start a retro for days with no runs', async () => {
    fake.answer('pipeline:list', () => ({ entries: [], errors: [] }))
    renderScreen()

    const journal = await openRoutine('Journal')
    fireEvent.click(within(journal).getByRole('button', { name: 'Retro…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Retro of Journal' })

    expect(await within(dialog).findByText('No runs on these days.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Start the retro' })).toBeDisabled()
  })
})
