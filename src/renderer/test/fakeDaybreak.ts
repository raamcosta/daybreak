import { act } from '@testing-library/react'
import { vi } from 'vitest'
import type {
  DaybreakApi,
  IpcArgs,
  IpcChannel,
  IpcEvent,
  IpcEventPayload,
  IpcResponse
} from '@shared/ipc'

type Handler<C extends IpcChannel> = (
  ...args: IpcArgs<C>
) => IpcResponse<C> | Promise<IpcResponse<C>>
type Handlers = { [C in IpcChannel]?: Handler<C> }

export interface FakeDaybreak {
  invoke: ReturnType<typeof vi.fn>
  /** Replaces the answer of one channel. */
  answer<C extends IpcChannel>(channel: C, handler: Handler<C>): void
  /** Sends an event from "main" to every listener. */
  emit<E extends IpcEvent>(event: E, payload: IpcEventPayload<E>): void
  /** Every request sent on a channel, in order. */
  calls(channel: IpcChannel): unknown[]
}

/** Installs a fake `window.daybreak`. Channels without a handler reject. */
export function installFakeDaybreak(handlers: Handlers): FakeDaybreak {
  const current: Handlers = { ...handlers }
  const listeners = new Map<IpcEvent, Set<(payload: unknown) => void>>()

  const invoke = vi.fn(async (channel: IpcChannel, ...args: unknown[]) => {
    const handler = current[channel] as ((...a: unknown[]) => unknown) | undefined
    if (!handler) throw new Error(`No fake for ${channel}`)
    return handler(...args)
  })

  const api: DaybreakApi = {
    invoke: invoke as DaybreakApi['invoke'],
    on: ((event: IpcEvent, listener: (payload: unknown) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    }) as DaybreakApi['on']
  }
  window.daybreak = api

  return {
    invoke,
    answer(channel, handler) {
      ;(current as Record<string, unknown>)[channel] = handler
    },
    emit(event, payload) {
      act(() => {
        for (const listener of listeners.get(event) ?? []) listener(payload)
      })
    },
    calls(channel) {
      return invoke.mock.calls.filter(([c]) => c === channel).map(([, request]) => request)
    }
  }
}
