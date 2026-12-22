import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PORT,
  endpoint,
  readOptions,
  sameState,
  tabState
} from '../../../../../extensions/chrome/state.js'

const normal = { id: 1, type: 'normal', incognito: false }
const tab = { id: 7, windowId: 1, url: 'https://example.com/', title: 'Example', incognito: false }

describe('the Chrome extension', () => {
  it('sends the active tab of a normal window', () => {
    expect(tabState(normal, tab)).toEqual({
      tabId: 7,
      windowId: 1,
      url: 'https://example.com/',
      title: 'Example'
    })
    expect(tabState(normal, { ...tab, url: undefined, title: undefined })).toMatchObject({
      url: '',
      title: ''
    })
  })

  it('never sends incognito tabs, other window types or missing tabs', () => {
    expect(tabState({ ...normal, incognito: true }, tab)).toBeNull()
    expect(tabState(normal, { ...tab, incognito: true })).toBeNull()
    expect(tabState({ ...normal, type: 'popup' }, tab)).toBeNull()
    expect(tabState(normal, { ...tab, id: undefined })).toBeNull()
    expect(tabState(normal, undefined)).toBeNull()
    expect(tabState(null, tab)).toBeNull()
  })

  it('skips a state that is the same as the last one sent', () => {
    const state = tabState(normal, tab)
    expect(sameState(state, tabState(normal, { ...tab }))).toBe(true)
    expect(sameState(state, tabState(normal, { ...tab, title: 'Example (1)' }))).toBe(false)
    expect(sameState(state, tabState(normal, { ...tab, id: 8 }))).toBe(false)
    expect(sameState(state, undefined)).toBe(false)
  })

  it('fills in the default port and trims the token', () => {
    expect(readOptions({})).toEqual({ token: '', port: DEFAULT_PORT })
    expect(readOptions({ token: ' abc \n', port: '50000' })).toEqual({ token: 'abc', port: 50000 })
    expect(readOptions({ token: 5, port: 80 })).toEqual({ token: '', port: DEFAULT_PORT })
    expect(endpoint(50000, 'tab')).toBe('http://127.0.0.1:50000/tab')
  })
})
