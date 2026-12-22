import { describe, expect, it } from 'vitest'
import { isIpcChannel, isIpcEvent } from './ipc'

describe('ipc channel list', () => {
  it('knows listed channels and events and rejects others', () => {
    expect(isIpcChannel('app:getVersion')).toBe(true)
    expect(isIpcChannel('toString')).toBe(false)
    expect(isIpcEvent('app:focusChanged')).toBe(true)
    expect(isIpcEvent('app:getVersion')).toBe(false)
  })
})
