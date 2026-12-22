import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { RoutineDefinition, SourceDefinition } from '@shared/pipeline'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { makeRun } from '@renderer/test/runFixtures'
import { SIDEBAR_STORAGE_KEY } from '@renderer/app/useSidebarCollapsed'
import { App } from './App'

let fake: FakeDaybreak

/** The app opens on the Board; these tests start on Today. */
function renderToday(): void {
  render(<App />)
  const rail = screen.getByRole('navigation', { name: 'Screens' })
  fireEvent.click(within(rail).getByRole('button', { name: 'Today' }))
}

describe('App', () => {
  beforeEach(() => {
    localStorage.clear()
    fake = installFakeDaybreak({
      'app:getVersion': () => '1.2.3',
      'routines:list': () => ({ entries: [], errors: [] }),
      'pipeline:list': () => ({ entries: [], errors: [] }),
      'runs:status': () => ({ running: [], queued: [], maxConcurrent: 2, recent: [] }),
      'settings:get': () => DEFAULT_SETTINGS,
      'builder:definitions': () => ({
        routines: { entries: [], errors: [] },
        sources: { entries: [], errors: [] },
        unsaved: []
      })
    })
  })

  it('opens on the Board', () => {
    render(<App />)

    expect(screen.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows the first-launch empty state and the app version', async () => {
    renderToday()

    expect(
      await screen.findByRole('button', { name: 'Create your first routine' })
    ).toBeInTheDocument()
    expect(await screen.findByText('Version 1.2.3')).toBeInTheDocument()
    expect(fake.calls('app:getVersion')).toHaveLength(1)
  })

  it('moves between screens from the icon rail', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    expect(await screen.findByRole('region', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  })
  it('has the Board first, then Today and History', async () => {
    fake.answer('board:getSnapshot', () => {
      throw new Error('Not in this test')
    })
    render(<App />)

    const rail = screen.getByRole('navigation', { name: 'Screens' })
    const names = within(rail)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
    expect(names.slice(0, 3)).toEqual(['Board', 'Today', 'History'])

    expect(await screen.findByRole('region', { name: 'Board' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Board' })).toHaveAttribute('aria-current', 'page')
  })

  it('keeps the builder chat when I go to another screen and back', async () => {
    renderToday()

    fireEvent.click(await screen.findByRole('button', { name: 'Create your first routine' }))
    expect(await screen.findByRole('region', { name: 'Builder' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByRole('region', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Builder' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to the builder' }))
    expect(await screen.findByRole('region', { name: 'Builder' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back to the builder' })).not.toBeInTheDocument()
    expect(fake.calls('builder:definitions')).toHaveLength(1)
  })

  it('asks before an Edit closes an open builder chat, and keeps the chat when I say no', async () => {
    const github = {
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
    fake.answer('builder:definitions', () => ({
      routines: { entries: [], errors: [] },
      sources: { entries: [github], errors: [] },
      unsaved: []
    }))
    fake.answer('sources:latestData', () => null)
    fake.answer('builder:cancel', () => undefined)
    fake.answer('builder:submitSource', () => ({
      outcome: 'chat',
      sessionId: 's1',
      cwd: '/routines',
      tasks: []
    }))
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Sources' }))
    fireEvent.click(await screen.findByRole('button', { name: 'New source' }))
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Slack' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'My mentions' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('log', { name: 'Builder chat' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sources' }))
    fireEvent.click(await screen.findByRole('button', { name: 'GitHub' }))
    const detail = await screen.findByRole('region', { name: 'GitHub' })
    fireEvent.click(within(detail).getByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog', { name: 'Close the open builder chat?' })
    expect(dialog).toHaveTextContent('The builder chat for the source slack is still open.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep that chat' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Back to the builder (slack)' }))
    expect(await screen.findByRole('log', { name: 'Builder chat' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sources' }))
    fireEvent.click(await screen.findByRole('button', { name: 'GitHub' }))
    fireEvent.click(
      within(await screen.findByRole('region', { name: 'GitHub' })).getByRole('button', {
        name: 'Edit'
      })
    )
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close it and go on' })
    )
    expect(await screen.findByRole('heading', { name: 'Edit github' })).toBeInTheDocument()
    expect(screen.queryByRole('log', { name: 'Builder chat' })).not.toBeInTheDocument()
  })

  it('opens a retro chat from Routines, and goes back to it without a second retro', async () => {
    const journal = {
      id: 'journal',
      definition: RoutineDefinition.parse({
        title: 'Journal',
        description: 'My day',
        schedule: { days: ['mon'], time: '08:00' },
        steps: [{ id: 'report', type: 'report' }]
      }),
      dir: '/routines/routines/journal',
      hash: 'journal-1'
    }
    const run = makeRun({
      routineId: 'journal',
      routineTitle: 'Journal',
      runId: '0800-aaaa',
      state: 'done',
      steps: [{ step: { id: 'report', type: 'report' }, state: 'done' }]
    })
    fake.answer('builder:definitions', () => ({
      routines: { entries: [journal], errors: [] },
      sources: { entries: [], errors: [] },
      unsaved: []
    }))
    fake.answer('scheduler:status', () => ({ routines: { journal: {} } }))
    fake.answer('pipeline:list', (filter) =>
      filter.routineId ? { entries: [run], errors: [] } : { entries: [], errors: [] }
    )
    fake.answer('builder:startRetro', () => ({ sessionId: 'r1', cwd: '/routines', runs: 1 }))
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Routines' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Journal' }))
    const card = await screen.findByRole('region', { name: 'Journal' })
    fireEvent.click(within(card).getByRole('button', { name: 'Retro…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Retro of Journal' })
    const start = within(dialog).getByRole('button', { name: 'Start the retro' })
    await waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)

    expect(await screen.findByRole('heading', { name: 'Retro of journal' })).toBeInTheDocument()
    expect(await screen.findByRole('log', { name: 'Builder chat' })).toBeInTheDocument()
    const day = run.file.forDate
    expect(fake.calls('builder:startRetro')).toEqual([
      { routineId: 'journal', scope: { kind: 'period', from: day, to: expect.any(String) } }
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the builder (journal)' }))
    expect(await screen.findByRole('log', { name: 'Builder chat' })).toBeInTheDocument()
    expect(fake.calls('builder:startRetro')).toHaveLength(1)
  })

  describe('sidebar', () => {
    const toggle = (): HTMLElement => screen.getByRole('button', { name: 'Toggle sidebar' })
    const sidebarShown = (): boolean => screen.queryByRole('heading', { name: 'Daybreak' }) !== null
    const go = (tab: string): void => {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${tab}`) }))
    }

    it('is open on Today and collapsed on the other tabs when nothing is saved', () => {
      render(<App />)

      expect(sidebarShown()).toBe(true)
      expect(toggle()).toHaveAttribute('aria-expanded', 'true')
      for (const tab of ['History', 'Routines', 'Sources', 'Settings']) {
        go(tab)
        expect(sidebarShown()).toBe(false)
        expect(toggle()).toHaveAttribute('aria-expanded', 'false')
      }
    })

    it("restores each tab's own state when I switch tabs, also after a restart", () => {
      const { unmount } = render(<App />)
      go('Today')

      fireEvent.click(toggle())
      expect(sidebarShown()).toBe(false)
      go('Settings')
      fireEvent.click(toggle())
      expect(sidebarShown()).toBe(true)
      go('Today')
      expect(sidebarShown()).toBe(false)
      go('Routines')
      expect(sidebarShown()).toBe(false)
      expect(JSON.parse(localStorage.getItem(SIDEBAR_STORAGE_KEY) ?? '')).toEqual({
        today: true,
        settings: false
      })

      unmount()
      render(<App />)
      go('Today')
      expect(sidebarShown()).toBe(false)
      go('Settings')
      expect(sidebarShown()).toBe(true)
    })

    it('toggles with Cmd+\\', () => {
      render(<App />)

      fireEvent.keyDown(window, { key: '\\', metaKey: true })
      expect(sidebarShown()).toBe(false)
      fireEvent.keyDown(window, { key: '\\', metaKey: true })
      expect(sidebarShown()).toBe(true)
    })

    it('shows Find in the title row while collapsed', () => {
      render(<App />)

      go('History')
      const find = screen.getByRole('searchbox', { name: 'Find' })
      fireEvent.change(find, { target: { value: 'standup' } })
      fireEvent.click(toggle())
      expect(sidebarShown()).toBe(true)
      expect(screen.getAllByRole('searchbox', { name: 'Find' })).toHaveLength(1)
      expect(screen.getByRole('searchbox', { name: 'Find' })).toHaveValue('standup')
    })

    it('keeps Back to the builder and the runs in the icon rail while collapsed', async () => {
      fake.answer('runs:status', () => ({
        running: [
          {
            id: 'q1',
            kind: 'plan',
            label: 'Plan: Journal',
            period: 'day',
            queuedAt: '2026-11-09T08:00:00Z'
          }
        ],
        queued: [],
        maxConcurrent: 2,
        recent: []
      }))
      renderToday()

      fireEvent.click(await screen.findByRole('button', { name: 'Create your first routine' }))
      expect(await screen.findByRole('region', { name: 'Builder' })).toBeInTheDocument()
      go('History')
      expect(sidebarShown()).toBe(false)

      const rail = screen.getByRole('navigation', { name: 'Screens' })
      expect(await within(rail).findByRole('status', { name: 'Runs' })).toHaveTextContent('1')
      fireEvent.click(within(rail).getByRole('button', { name: 'Back to the builder' }))
      expect(await screen.findByRole('region', { name: 'Builder' })).toBeInTheDocument()
    })
  })
})
