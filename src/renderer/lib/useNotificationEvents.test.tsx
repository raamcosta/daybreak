import { act, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DaybreakApi, IpcEvent, RunToOpen } from '@shared/ipc'
import { Toaster } from '@renderer/components/ui/sonner'
import { useNotificationEvents } from './useNotificationEvents'

const open: RunToOpen = {
  ref: { date: '2026-11-06', routineId: 'journal', runId: '0930-a1b2' },
  stepId: 'approve-goals'
}

let listeners: Map<IpcEvent, (payload: unknown) => void>

function emit(event: IpcEvent, payload: unknown): void {
  const listener = listeners.get(event)
  if (!listener) throw new Error(`No listener for ${event}`)
  act(() => listener(payload))
}

function Harness({ onOpen }: { onOpen: (run: RunToOpen) => void }): React.JSX.Element {
  useNotificationEvents(onOpen)
  return <Toaster />
}

describe('useNotificationEvents', () => {
  beforeEach(() => {
    listeners = new Map()
    const api: DaybreakApi = {
      invoke: vi.fn() as DaybreakApi['invoke'],
      on: ((event: IpcEvent, listener: (payload: unknown) => void) => {
        listeners.set(event, listener)
        return () => listeners.delete(event)
      }) as DaybreakApi['on']
    }
    window.daybreak = api
  })

  it('shows a toast whose Open button opens the run', async () => {
    const onOpen = vi.fn()
    render(<Harness onOpen={onOpen} />)

    emit('notifications:toast', { title: 'Fill daily goals', body: 'Due at 10:00', open })

    expect(await screen.findByText('Fill daily goals')).toBeInTheDocument()
    expect(screen.getByText('Due at 10:00')).toBeInTheDocument()
    act(() => screen.getByRole('button', { name: 'Open' }).click())
    expect(onOpen).toHaveBeenCalledWith(open)
  })

  it('shows an error toast for a failed run, whose Open button opens it at the failed step', async () => {
    const onOpen = vi.fn()
    const failedAt: RunToOpen = { ...open, stepId: 'analyse' }
    render(<Harness onOpen={onOpen} />)

    emit('notifications:toast', {
      title: 'Journal failed',
      body: 'At "analyse": MCP server timed out',
      open: failedAt,
      tone: 'error'
    })

    const toastElement = (await screen.findByText('Journal failed')).closest('li')
    expect(toastElement).toHaveAttribute('data-type', 'error')
    act(() =>
      within(toastElement as HTMLElement)
        .getByRole('button', { name: 'Open' })
        .click()
    )
    expect(onOpen).toHaveBeenCalledWith(failedAt)
  })

  it('shows a toast without Open when there is no run', async () => {
    render(<Harness onOpen={vi.fn()} />)

    emit('notifications:toast', { title: 'Morning runs done', body: '2 reports ready' })

    const title = await screen.findByText('Morning runs done')
    const toastElement = title.closest('li')
    expect(toastElement).not.toBeNull()
    expect(
      within(toastElement as HTMLElement).queryByRole('button', { name: 'Open' })
    ).not.toBeInTheDocument()
  })

  it('opens the run on pipeline:open', () => {
    const onOpen = vi.fn()
    render(<Harness onOpen={onOpen} />)

    emit('pipeline:open', open)

    expect(onOpen).toHaveBeenCalledWith(open)
  })

  it('stops listening on unmount', () => {
    const { unmount } = render(<Harness onOpen={vi.fn()} />)

    unmount()

    expect(listeners.size).toBe(0)
  })
})
