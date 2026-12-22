import { describe, expect, it, vi } from 'vitest'
import type { CollectorStatus } from '@shared/board'
import type { Collector } from '../../types'
import { testContext } from '../testContext'
import { HERDR_WAITING_FOR_SETTINGS, HerdrBackendCollector, herdrBackendLink } from './backend'

function fakeInput(message: string): Collector & { starts: number; stops: number } {
  const input = {
    id: 'herdr',
    label: 'herdr',
    mode: 'push' as const,
    starts: 0,
    stops: 0,
    start: () => void input.starts++,
    stop: () => void input.stops++,
    status: (): CollectorStatus => ({
      id: 'herdr',
      label: 'herdr',
      mode: 'push',
      state: 'live',
      message,
      lastEventAt: null,
      lastPollAt: null
    })
  }
  return input
}

describe('herdr backend', () => {
  it('listens to the picked backend, and moves over when the pick changes', async () => {
    const link = herdrBackendLink('tui')
    const tui = fakeInput('tui')
    const app = fakeInput('app')
    const collector = new HerdrBackendCollector(link, { tui: () => tui, app: () => app })
    const ctx = testContext()

    collector.start(ctx)
    expect(collector.status().message).toBe('tui')
    expect(tui.starts).toBe(1)

    link.use('app')
    await vi.waitFor(() => expect(app.starts).toBe(1))
    expect(tui.stops).toBe(1)
    expect(collector.status().message).toBe('app')
    expect(ctx.statusChanges).toBe(1)

    collector.stop()
    link.use('tui')
    expect(tui.starts).toBe(1)
    collector.start(ctx)
    expect(tui.starts).toBe(2)
    expect(collector.status().message).toBe('tui')
  })

  describe('before settings say which herdr to use', () => {
    function waiting(): {
      link: ReturnType<typeof herdrBackendLink>
      tui: ReturnType<typeof fakeInput>
      app: ReturnType<typeof fakeInput>
      collector: HerdrBackendCollector
    } {
      const link = herdrBackendLink()
      const tui = fakeInput('tui')
      const app = fakeInput('app')
      const collector = new HerdrBackendCollector(link, { tui: () => tui, app: () => app })
      return { link, tui, app, collector }
    }

    it('starts nothing, and says it waits', () => {
      const { tui, app, collector } = waiting()

      expect(collector.start(testContext())).toBeUndefined()

      expect(tui.starts + app.starts).toBe(0)
      expect(collector.status()).toMatchObject({
        state: 'off',
        message: HERDR_WAITING_FOR_SETTINGS
      })
    })

    it('never starts the tui when the app is saved', async () => {
      const { link, tui, app, collector } = waiting()
      const ctx = testContext()
      collector.start(ctx)

      link.use('app')

      await vi.waitFor(() => expect(app.starts).toBe(1))
      expect(tui.starts).toBe(0)
      expect(tui.stops).toBe(0)
      expect(collector.status().message).toBe('app')
      expect(ctx.statusChanges).toBe(1)
    })

    it('starts the tui once settings say tui', async () => {
      const { link, tui, app, collector } = waiting()
      collector.start(testContext())

      link.use('tui')

      await vi.waitFor(() => expect(tui.starts).toBe(1))
      expect(app.starts).toBe(0)
      expect(collector.status().message).toBe('tui')
    })

    it('starts nothing when stopped before settings arrive', async () => {
      const { link, tui, app, collector } = waiting()
      collector.start(testContext())
      collector.stop()

      link.use('app')
      await Promise.resolve()

      expect(tui.starts + app.starts).toBe(0)
      expect(tui.stops + app.stops).toBe(0)
    })

    it('still moves over when the pick changes later', async () => {
      const { link, tui, app, collector } = waiting()
      collector.start(testContext())
      link.use('app')
      await vi.waitFor(() => expect(app.starts).toBe(1))

      link.use('tui')

      await vi.waitFor(() => expect(tui.starts).toBe(1))
      expect(app.stops).toBe(1)
      expect(collector.status().message).toBe('tui')
    })

    it('starts at once when started after settings arrived', () => {
      const { link, tui, collector } = waiting()
      link.use('tui')

      collector.start(testContext())

      expect(tui.starts).toBe(1)
    })
  })
})
