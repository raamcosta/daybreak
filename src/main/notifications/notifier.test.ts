import { describe, expect, it } from 'vitest'
import {
  Notifier,
  failedText,
  waitingText,
  type NotificationLike,
  type NotifierDeps
} from './notifier'

interface FakeNotification extends NotificationLike {
  title: string
  body: string
  shown: boolean
  click(): void
}

function fakes(focused: boolean): {
  deps: NotifierDeps
  notifications: FakeNotification[]
  sent: Array<{ event: string; payload: unknown }>
  revealed: () => number
} {
  const notifications: FakeNotification[] = []
  const sent: Array<{ event: string; payload: unknown }> = []
  let reveals = 0
  const deps: NotifierDeps = {
    createNotification({ title, body }) {
      let onClick = (): void => {}
      const notification: FakeNotification = {
        title,
        body,
        shown: false,
        on: (_event, listener) => {
          onClick = listener
        },
        show() {
          notification.shown = true
        },
        click: () => onClick()
      }
      notifications.push(notification)
      return notification
    },
    window: () => ({
      isFocused: () => focused,
      reveal: () => {
        reveals++
      },
      send: (event, payload) => {
        sent.push({ event, payload })
      }
    })
  }
  return { deps, notifications, sent, revealed: () => reveals }
}

const ref = { date: '2026-11-06', routineId: 'journal', runId: '0930-a1b2' }
const waiting = { ref, routineTitle: 'Journal', stepId: 'approve-note', kind: 'approve' as const }

describe('waitingText', () => {
  it('says what waits for me', () => {
    expect(waitingText(waiting)).toBe('Waiting for your approval at "approve-note"')
    expect(waitingText({ ...waiting, stepId: 'report', kind: 'report' })).toBe(
      'The report is ready'
    )
    expect(waitingText({ ...waiting, stepId: 'retro-approve' })).toBe(
      'The retro has ideas to approve'
    )
  })
})

const failed = {
  ref,
  routineTitle: 'Journal',
  stepId: 'analyse',
  error: 'MCP server timed out\n    at connect (mcp.js:12)'
}

describe('failedText', () => {
  it('names the routine, the step and the first line of the error', () => {
    expect(failedText(failed)).toEqual({
      title: 'Journal failed',
      body: 'At "analyse": MCP server timed out'
    })
  })

  it('shortens a long error', () => {
    const { body } = failedText({ ...failed, error: 'x'.repeat(500) })

    expect(body).toBe(`At "analyse": ${'x'.repeat(119)}…`)
  })

  it('skips empty lines, and leaves out an empty error', () => {
    expect(failedText({ ...failed, error: '\n  \nNo token' }).body).toBe('At "analyse": No token')
    expect(failedText({ ...failed, error: '' }).body).toBe('At "analyse"')
  })
})

describe('Notifier', () => {
  it('shows an OS notification when the window is not focused, and opens the window on click', () => {
    const { deps, notifications, sent, revealed } = fakes(false)

    new Notifier(deps).runWaiting(waiting)

    expect(notifications).toEqual([
      expect.objectContaining({
        title: 'Journal',
        body: 'Waiting for your approval at "approve-note"',
        shown: true
      })
    ])
    notifications[0].click()
    expect(revealed()).toBe(1)
    expect(sent).toEqual([{ event: 'pipeline:open', payload: { ref, stepId: 'approve-note' } }])
  })

  it('tells about a failed step, and a click opens the run at that step', () => {
    const { deps, notifications, sent, revealed } = fakes(false)

    new Notifier(deps).runFailed(failed)

    expect(notifications).toEqual([
      expect.objectContaining({
        title: 'Journal failed',
        body: 'At "analyse": MCP server timed out',
        shown: true
      })
    ])
    notifications[0].click()
    expect(revealed()).toBe(1)
    expect(sent).toEqual([{ event: 'pipeline:open', payload: { ref, stepId: 'analyse' } }])
  })

  it('shows an error toast for a failed step when the window is focused', () => {
    const { deps, notifications, sent } = fakes(true)

    new Notifier(deps).runFailed(failed)

    expect(notifications).toHaveLength(0)
    expect(sent).toEqual([
      {
        event: 'notifications:toast',
        payload: {
          title: 'Journal failed',
          body: 'At "analyse": MCP server timed out',
          open: { ref, stepId: 'analyse' },
          tone: 'error'
        }
      }
    ])
  })

  it('shows an in-app toast instead when the window is focused', () => {
    const { deps, notifications, sent } = fakes(true)

    new Notifier(deps).runWaiting({ ...waiting, stepId: 'report', kind: 'report' })

    expect(notifications).toHaveLength(0)
    expect(sent).toEqual([
      {
        event: 'notifications:toast',
        payload: {
          title: 'Journal',
          body: 'The report is ready',
          open: { ref, stepId: 'report' }
        }
      }
    ])
  })
})
