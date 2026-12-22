import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoutineEntry, SourceEntry } from '@shared/builder'
import type { SourceDataFile } from '@shared/model'
import { RoutineDefinition, SourceDefinition } from '@shared/pipeline'
import { NavigationContext } from '@renderer/app/navigation'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { SourcesScreen } from './SourcesScreen'

function source(id: string, title: string, extra: Partial<SourceDefinition> = {}): SourceEntry {
  return {
    id,
    definition: SourceDefinition.parse({
      title,
      description: `${title} activity`,
      tools: ['mcp__github__search'],
      ...extra
    }),
    dir: `/routines/sources/${id}`,
    hash: `${id}-1`
  }
}

const journal: RoutineEntry = {
  id: 'journal',
  definition: RoutineDefinition.parse({
    title: 'Journal',
    description: 'Daily note',
    schedule: { days: ['mon'], time: '08:00' },
    steps: [
      {
        parallel: [
          { id: 'code', type: 'source', sources: ['github'] },
          { id: 'count', type: 'script', run: 'count.sh' }
        ]
      },
      { id: 'report', type: 'report' }
    ]
  }),
  dir: '/routines/routines/journal',
  hash: 'journal-1'
}

const navigate = vi.fn()

function renderScreen(): void {
  render(
    <NavigationContext.Provider value={navigate}>
      <SourcesScreen />
    </NavigationContext.Provider>
  )
}

let fake: FakeDaybreak
let data: Record<string, SourceDataFile | null>

beforeEach(() => {
  data = {
    github: {
      sourceId: 'github',
      period: '2026-11-04',
      path: '/routines/data/2026-11-04/github.md',
      content: '# GitHub\n\n- PR #12 Fix login'
    },
    slack: null
  }
  fake = installFakeDaybreak({
    'builder:definitions': () => ({
      sources: {
        entries: [
          source('slack', 'Slack', { model: 'haiku' }),
          source('github', 'GitHub', { reuse: 'period', icon: 'git-pull-request' })
        ],
        errors: [{ id: 'calendar', dir: '/routines/sources/calendar', error: 'missing source.md' }]
      },
      routines: { entries: [journal], errors: [] },
      unsaved: []
    }),
    'sources:latestData': (id) => data[id] ?? null,
    'shell:openPath': () => undefined
  })
})

async function openSource(name: string): Promise<HTMLElement> {
  const grid = await screen.findByRole('list', { name: 'Source list' })
  fireEvent.click(within(grid).getByRole('button', { name }))
  return screen.findByRole('region', { name })
}

describe('Sources', () => {
  it('shows a card for each source with its kind and use, and load errors', async () => {
    renderScreen()

    const grid = await screen.findByRole('list', { name: 'Source list' })
    expect(
      within(grid)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual([expect.stringContaining('GitHub'), expect.stringContaining('Slack'), 'Edit'])
    expect(within(grid).getByRole('button', { name: 'GitHub' })).toHaveAccessibleDescription(
      'AI prompt · One dayUsed by 1 routine'
    )
    expect(within(grid).getByRole('button', { name: 'Slack' })).toHaveAccessibleDescription(
      'AI prompt · What is true nowNot used by a routine'
    )
    expect(
      within(screen.getByRole('region', { name: "calendar can't be read" })).getByText(
        'missing source.md'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'GitHub' })).not.toBeInTheDocument()
  })

  it('shows the icon each source picked, and the database icon for the rest', async () => {
    renderScreen()

    const grid = await screen.findByRole('list', { name: 'Source list' })
    const iconOf = (name: string): string | null | undefined =>
      within(grid).getByRole('button', { name }).querySelector('svg')?.getAttribute('data-icon')
    expect(iconOf('GitHub')).toBe('git-pull-request')
    expect(iconOf('Slack')).toBe('default-source')

    const github = await openSource('GitHub')
    expect(
      within(github).getByRole('heading', { name: 'GitHub', level: 2 }).previousElementSibling
    ).toHaveAttribute('data-icon', 'git-pull-request')
  })

  it('opens a source with its settings, the routines that use it and its newest output', async () => {
    renderScreen()
    const detail = await openSource('GitHub')

    expect(within(detail).getByRole('button', { name: 'Back to sources' })).toHaveFocus()
    expect(within(detail).getByText('AI prompt')).toBeInTheDocument()
    expect(within(detail).getByText('mcp__github__search')).toBeInTheDocument()
    expect(within(detail).getByText('Default')).toBeInTheDocument()
    expect(within(detail).getByText('One day')).toBeInTheDocument()
    expect(
      within(detail).getByText('One day at a time. Each day is saved, and every routine reuses it.')
    ).toBeInTheDocument()
    fireEvent.click(within(detail).getByRole('button', { name: 'Edit Journal' }))
    expect(navigate).toHaveBeenCalledWith({
      id: 'builder',
      target: { kind: 'routine', id: 'journal' }
    })
    const output = within(detail).getByRole('region', { name: 'Latest output' })
    expect(await within(output).findByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
    expect(within(output).getByText('2026-11-04')).toBeInTheDocument()

    fireEvent.click(within(output).getByRole('button', { name: 'Open file' }))
    expect(fake.calls('shell:openPath')).toEqual(['/routines/data/2026-11-04/github.md'])
  })

  it('shows another source and when it has no output', async () => {
    renderScreen()
    const detail = await openSource('Slack')

    expect(within(detail).getByText('haiku')).toBeInTheDocument()
    expect(within(detail).getByText('No routine')).toBeInTheDocument()
    expect(within(detail).getByText('What is true now, on every routine run.')).toBeInTheDocument()
    expect(await within(detail).findByText(/No output yet/)).toBeInTheDocument()
  })

  it('goes back to the grid with Back or Escape, with the focus on the card', async () => {
    renderScreen()
    let detail = await openSource('Slack')

    fireEvent.click(within(detail).getByRole('button', { name: 'Back to sources' }))
    const grid = await screen.findByRole('list', { name: 'Source list' })
    expect(within(grid).getByRole('button', { name: 'Slack' })).toHaveFocus()

    detail = await openSource('Slack')
    fireEvent.keyDown(within(detail).getByRole('button', { name: 'Edit' }), { key: 'Escape' })
    expect(await screen.findByRole('list', { name: 'Source list' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Slack' })).not.toBeInTheDocument()
  })

  it('runs a source now and shows its new output', async () => {
    let finish: () => void = () => undefined
    fake.answer(
      'sources:runNow',
      () =>
        new Promise((resolve) => {
          finish = () => {
            data.github = { ...(data.github as SourceDataFile), content: '# Fresh output' }
            resolve({ period: '2026-11-05' })
          }
        })
    )
    renderScreen()
    const detail = await openSource('GitHub')

    fireEvent.click(within(detail).getByRole('button', { name: 'Run now' }))

    expect(within(detail).getByRole('button', { name: 'Running…' })).toBeDisabled()
    expect(fake.calls('sources:runNow')).toEqual(['github'])
    finish()
    expect(await within(detail).findByRole('heading', { name: 'Fresh output' })).toBeInTheDocument()
    await waitFor(() =>
      expect(within(detail).getByRole('button', { name: 'Run now' })).toBeEnabled()
    )
  })

  it('makes a new source and edits one in the builder', async () => {
    renderScreen()
    await screen.findByRole('list', { name: 'Source list' })

    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    expect(navigate).toHaveBeenLastCalledWith({ id: 'builder', target: { kind: 'source' } })
    fireEvent.click(screen.getByRole('button', { name: 'Edit calendar' }))
    expect(navigate).toHaveBeenLastCalledWith({
      id: 'builder',
      target: { kind: 'source', id: 'calendar' }
    })

    const detail = await openSource('GitHub')
    fireEvent.click(within(detail).getByRole('button', { name: 'Edit' }))
    expect(navigate).toHaveBeenLastCalledWith({
      id: 'builder',
      target: { kind: 'source', id: 'github' }
    })
  })

  it('says how to start when there are no sources', async () => {
    fake.answer('builder:definitions', () => ({
      sources: { entries: [], errors: [] },
      routines: { entries: [], errors: [] },
      unsaved: []
    }))
    renderScreen()

    fireEvent.click(await screen.findByRole('button', { name: 'Create your first source' }))
    expect(navigate).toHaveBeenLastCalledWith({ id: 'builder', target: { kind: 'source' } })
  })

  it('reads the sources again when a file changes', async () => {
    renderScreen()
    await screen.findByRole('list', { name: 'Source list' })
    fake.answer('builder:definitions', () => ({
      sources: { entries: [source('jira', 'Jira')], errors: [] },
      routines: { entries: [], errors: [] },
      unsaved: []
    }))

    fake.emit('builder:definitionsChanged', {})

    expect(await screen.findByRole('button', { name: 'Jira' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument()
  })
})
