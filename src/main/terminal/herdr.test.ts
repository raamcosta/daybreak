import { describe, expect, it } from 'vitest'
import type { HerdrBackend } from '@shared/settings'
import { pickedHerdr, type Herdr } from './herdr'

const workspaces = { defaultWorkspace: 'routines', workspaceFolders: { app: '/app' } }

function fake(name: string): Herdr {
  return {
    ...workspaces,
    isRunning: async () => name === 'tui',
    openInTerminal: async () => ({ via: 'ghostty' }),
    openNewTab: async () => ({ workspaceId: name, tabId: 't', paneId: 'p' }),
    openClaudePane: async () => ({ workspaceId: name, tabId: 't', paneId: 'p', sessionId: null }),
    paneExists: async () => true,
    focusTab: async () => undefined
  }
}

describe('picked herdr', () => {
  it('sends each call to the backend picked at that moment', async () => {
    let picked: HerdrBackend = 'tui'
    const herdr = pickedHerdr({ tui: fake('tui'), app: fake('app') }, () => picked)

    expect(await herdr.isRunning()).toBe(true)
    picked = 'app'
    expect(await herdr.isRunning()).toBe(false)
  })
})
