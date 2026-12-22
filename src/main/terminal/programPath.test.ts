import { describe, expect, it } from 'vitest'
import { programPath } from './programPath'

const HOME = '/Users/me'

function finds(...files: string[]): (file: string) => boolean {
  return (file) => files.includes(file)
}

describe('programPath', () => {
  it('takes ~/.local/bin first, without asking the login shell', () => {
    let asked = false
    const path = programPath('hc', {
      home: HOME,
      path: '/opt/homebrew/bin',
      loginPath: () => {
        asked = true
        return undefined
      },
      isExecutable: finds('/Users/me/.local/bin/hc', '/opt/homebrew/bin/hc')
    })
    expect(path).toBe('/Users/me/.local/bin/hc')
    expect(asked).toBe(false)
  })

  it("falls back to the app's PATH, then the login shell's", () => {
    expect(
      programPath('herdr', {
        home: HOME,
        path: '/usr/bin:/opt/homebrew/bin',
        loginPath: () => '/nope',
        isExecutable: finds('/opt/homebrew/bin/herdr')
      })
    ).toBe('/opt/homebrew/bin/herdr')
    expect(
      programPath('herdr', {
        home: HOME,
        path: '/usr/bin',
        loginPath: () => '/usr/bin:/Users/me/bin',
        isExecutable: finds('/Users/me/bin/herdr')
      })
    ).toBe('/Users/me/bin/herdr')
  })

  it('names ~/.local/bin when the program is nowhere, so the error says where it was expected', () => {
    expect(
      programPath('herdr-app', {
        home: HOME,
        path: '/usr/bin',
        loginPath: () => undefined,
        isExecutable: () => false
      })
    ).toBe('/Users/me/.local/bin/herdr-app')
  })
})
