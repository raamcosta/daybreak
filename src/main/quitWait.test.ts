import { describe, expect, it } from 'vitest'
import { finishBeforeQuit, type QuitApp } from './quitWait'

function fakeApp(): QuitApp & { fire(): boolean; quits: number } {
  let listener: ((event: { preventDefault(): void }) => void) | undefined
  const app = {
    quits: 0,
    on: (_event: 'will-quit', added: (event: { preventDefault(): void }) => void) => {
      listener = added
    },
    quit: () => {
      app.quits++
    },
    fire: () => {
      let prevented = false
      listener?.({ preventDefault: () => (prevented = true) })
      return prevented
    }
  }
  return app
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('finishBeforeQuit', () => {
  it('holds the quit until stop is done, then quits for real', async () => {
    const app = fakeApp()
    let stops = 0
    let finish = (): void => {}
    finishBeforeQuit(
      app,
      () => {
        stops++
        return new Promise<void>((resolve) => (finish = resolve))
      },
      1000
    )

    expect(app.fire()).toBe(true)
    await wait(10)
    expect(app.quits).toBe(0)
    finish()
    await wait(10)
    expect(app.quits).toBe(1)
    expect(app.fire()).toBe(false)
    expect(stops).toBe(1)
  })

  it('quits anyway when stop takes too long or fails', async () => {
    const slow = fakeApp()
    finishBeforeQuit(slow, () => new Promise<void>(() => {}), 20)
    slow.fire()
    await wait(60)
    expect(slow.quits).toBe(1)

    const broken = fakeApp()
    finishBeforeQuit(broken, () => Promise.reject(new Error('disk full')), 1000)
    broken.fire()
    await wait(10)
    expect(broken.quits).toBe(1)
  })
})
