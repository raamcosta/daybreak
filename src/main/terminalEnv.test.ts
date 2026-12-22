import { describe, expect, it } from 'vitest'
import { forgetLaunchTerminal } from './terminalEnv'

describe('the terminal Daybreak was started from', () => {
  it('is forgotten, so no Claude run of Daybreak is taken for that pane', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HC_TERMINAL_ID: 't30',
      HC_TERMINAL_SOCKET: '/tmp/hc.sock',
      HC_SCOPE: '10',
      HERDR_PANE_ID: 'p1',
      HERDR_ENV: '1',
      HERDR_SOCKET_PATH: '/tmp/herdr.sock',
      HC_SESSION: 'default',
      SHELL: '/bin/zsh'
    }
    forgetLaunchTerminal(env)
    expect(env).toEqual({
      PATH: '/usr/bin',
      HERDR_SOCKET_PATH: '/tmp/herdr.sock',
      HC_SESSION: 'default',
      SHELL: '/bin/zsh'
    })
  })
})
