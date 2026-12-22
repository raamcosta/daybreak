import { describe, expect, it } from 'vitest'
import { keyFromPaste, linkKeysIn, linkKey } from './keys'

describe('link keys from what I write', () => {
  it('reads a PR on any of its tabs as the PR itself', () => {
    expect(keyFromPaste('https://github.com/acme/app/pull/356/changes')).toBe(
      linkKey.pr('https://github.com/acme/app/pull/356')
    )
  })

  it('reads a link to a Slack reply as its thread', () => {
    expect(
      keyFromPaste(
        'https://acme.slack.com/archives/C0B1/p1797380000000200?thread_ts=1797376551.371509&cid=C0B1'
      )
    ).toBe(linkKey.slack('https://acme.slack.com/archives/C0B1/p1797376551371509'))
  })

  it('finds the links in a sentence, without the punctuation after them', () => {
    const slack = 'https://acme.slack.com/archives/C0B1/p1796384413755649'
    expect(linkKeysIn(`Can you make a card for this one? ${slack}. And ABC-1?`)).toEqual([
      linkKey.slack(slack)
    ])
  })
})
