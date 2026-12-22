import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linkKey, type BoardEvent } from '@shared/board'
import { linkInfo, linkInfos } from './links'
import { BoardStore } from './store'

const PR = 'https://github.com/example/app/pull/7'

function prEvent(id: string, ts: number, fields: Record<string, unknown>): BoardEvent {
  return {
    id,
    source: 'github',
    kind: 'pr',
    ts,
    keys: [linkKey.pr(PR)],
    payload: {
      url: PR,
      repo: 'example/app',
      number: 7,
      title: 'Fix the sync',
      author: 'me',
      branch: 'fix/search',
      isMine: true,
      state: 'open',
      draft: false,
      reviewAskedOfMe: false,
      reviewState: 'pending',
      ci: 'passing',
      reviewers: [],
      updatedAt: '2026-11-26T10:00:00Z',
      ...fields
    }
  }
}

describe('link info', () => {
  it("takes a PR's state from its newest event", () => {
    const events = [prEvent('1', 1, {}), prEvent('2', 2, { state: 'merged' })]
    expect(linkInfo(linkKey.pr(PR), events)).toMatchObject({
      title: 'Fix the sync',
      state: 'Merged',
      tone: 'ok'
    })
    expect(linkInfo(linkKey.pr(PR), events.slice(0, 1))).toMatchObject({ state: 'CI passing' })
  })

  it('skips events it cannot read, and keys nothing reported on', () => {
    const bad = { ...prEvent('3', 3, {}), payload: { nope: true } }
    expect(linkInfo(linkKey.pr(PR), [prEvent('1', 1, { ci: 'failing' }), bad])).toMatchObject({
      state: 'CI failing',
      tone: 'bad'
    })
    expect(linkInfo(linkKey.ticket('ABC-1'), [])).toBeNull()
  })

  it('names the conversation of a Slack message: its channel, a DM or a group DM', () => {
    const permalink = 'https://x.slack.com/archives/D1/p1795787572453759'
    const message = (fields: Record<string, unknown>): BoardEvent => ({
      id: 'm',
      source: 'slack',
      kind: 'message',
      ts: 1,
      keys: [linkKey.slack(permalink)],
      payload: {
        channelId: 'D1',
        channelName: null,
        author: 'Ivan',
        authorIsMe: false,
        isDm: true,
        isGroupDm: false,
        isSelfNote: false,
        mentionsMe: false,
        text: 'Are we ready?',
        ts: '1795787572.453759',
        threadTs: null,
        permalink,
        ...fields
      }
    })
    const titleOf = (fields: Record<string, unknown>): string | null | undefined =>
      linkInfo(linkKey.slack(permalink), [message(fields)])?.title
    expect(titleOf({})).toBe('DM with Ivan')
    expect(titleOf({ authorIsMe: true })).toBe('DM')
    expect(titleOf({ isGroupDm: true })).toBe('Group DM')
    expect(titleOf({ isDm: false, channelName: 'release' })).toBe('#release')
  })
})

describe('link infos of cards', () => {
  it('links a ticket Jira has not reported on to the Jira site it knows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'board-links-'))
    const store = BoardStore.open(dir, () => 1)
    try {
      const card = store.createCard(
        { title: 'Dark mode', links: [linkKey.ticket('ABC-2')] },
        { actor: 'rules', reason: 'test' }
      )
      expect(linkInfos(store, [card])).toEqual([])

      store.appendEvents([
        {
          id: 'jira-1',
          source: 'jira',
          kind: 'issue',
          ts: 1,
          keys: [linkKey.ticket('ABC-1')],
          payload: {
            key: 'ABC-1',
            summary: 'Another ticket',
            status: 'In Progress',
            statusCategory: 'in_progress',
            url: 'https://acme.example.net/browse/ABC-1',
            updatedAt: '2026-11-26T10:00:00.000+0000'
          }
        }
      ])
      expect(linkInfos(store, [card])).toEqual([
        {
          key: linkKey.ticket('ABC-2'),
          title: null,
          url: 'https://acme.example.net/browse/ABC-2',
          state: null,
          tone: 'neutral',
          quote: null,
          pane: null,
          resumable: false
        }
      ])
    } finally {
      store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
