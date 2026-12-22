import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings'
import { boardSnapshot } from '@renderer/features/board/fixtures'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { SettingsScreen } from './SettingsScreen'

let fake: FakeDaybreak
let saved: Settings

beforeEach(() => {
  saved = { ...DEFAULT_SETTINGS }
  fake = installFakeDaybreak({
    'settings:get': () => saved,
    'board:getSnapshot': () => boardSnapshot(),
    'routines:folder': () => '/Users/me/routines',
    'shell:openPath': () => undefined,
    'settings:update': (patch) => {
      saved = { ...saved, ...patch }
      return saved
    }
  })
})

describe('Settings', () => {
  it('shows the saved settings', async () => {
    render(<SettingsScreen />)

    expect(await screen.findByLabelText('Runs at a time')).toHaveValue(2)
    expect(screen.getByLabelText('Source model')).toHaveValue('sonnet')
    expect(screen.getByLabelText('Plan model')).toHaveValue('opus')
    expect(screen.getByLabelText('Deadline notice')).toHaveValue(15)
    expect(screen.getByLabelText('Terminal app')).toHaveValue('Ghostty')
    expect(screen.getByLabelText('Which herdr')).toHaveDisplayValue('herdr TUI')
    expect(screen.getByLabelText('herdr workspace')).toHaveValue('routines')
    expect(screen.getByLabelText('Open at login')).toBeChecked()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('shows the routines folder and opens it', async () => {
    render(<SettingsScreen />)

    expect(await screen.findByText('/Users/me/routines')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show routines folder' }))
    expect(fake.calls('shell:openPath')).toEqual(['/Users/me/routines'])
  })

  it('saves only the changed fields', async () => {
    render(<SettingsScreen />)

    fireEvent.change(await screen.findByLabelText('Runs at a time'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Plan model'), { target: { value: 'sonnet' } })
    fireEvent.change(screen.getByLabelText('herdr workspace'), { target: { value: ' chores ' } })
    fireEvent.click(screen.getByLabelText('Open at login'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(fake.calls('settings:update')).toEqual([
      { maxConcurrentRuns: 3, planModel: 'sonnet', herdrWorkspace: 'chores', openAtLogin: false }
    ])
    expect(await screen.findByLabelText('herdr workspace')).toHaveValue('chores')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('saves the Herdr app as the herdr to use', async () => {
    render(<SettingsScreen />)

    fireEvent.change(await screen.findByLabelText('Which herdr'), { target: { value: 'app' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(fake.calls('settings:update')).toEqual([{ herdrBackend: 'app' }])
    expect(await screen.findByLabelText('Which herdr')).toHaveDisplayValue('Herdr app')
  })

  it('saves workspace folders written one per line, and skips lines that are not pairs', async () => {
    render(<SettingsScreen />)

    fireEvent.change(await screen.findByLabelText('Workspace folders'), {
      target: { value: 'app = ~/acme/app\n\nnot a pair\n web=/code/web ' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(fake.calls('settings:update')).toEqual([
      { workspaceFolders: { app: '~/acme/app', web: '/code/web' } }
    ])
    expect(await screen.findByLabelText('Workspace folders')).toHaveValue(
      'app = ~/acme/app\nweb = /code/web'
    )
  })

  it('keeps a model set by hand in the list, and undoes changes', async () => {
    saved = { ...saved, sourceModel: 'claude-sonnet-4-5' }
    render(<SettingsScreen />)

    const model = await screen.findByLabelText('Source model')
    expect(model).toHaveValue('claude-sonnet-4-5')

    fireEvent.change(model, { target: { value: 'haiku' } })
    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }))

    expect(model).toHaveValue('claude-sonnet-4-5')
    expect(fake.calls('settings:update')).toEqual([])
  })

  it('shows why saving failed', async () => {
    fake.answer('settings:update', () => {
      throw new Error('Could not write settings.json')
    })
    render(<SettingsScreen />)

    fireEvent.change(await screen.findByLabelText('Runs at a time'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not write settings.json')
  })
})
