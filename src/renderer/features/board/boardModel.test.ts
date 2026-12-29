import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BOARD_SETTINGS,
  linkKey,
  type BoardSnapshot,
  type Card,
  type LinkInfo
} from '@shared/board'
import {
  chipRows,
  detailRows,
  formatWhen,
  herdrTab,
  labelTimes,
  linkRows,
  linkView,
  linkViews,
  rowKindName
} from './boardModel'

describe('times in a card', () => {
  it('shows the day for a move on another day than the board', () => {
    const friday = new Date(2026, 10, 27, 13, 5).getTime()
    expect(formatWhen(friday, '2026-11-27')).toBe('13:05')
    expect(formatWhen(friday, '2026-11-30')).toBe('Fri 27 Nov 13:05')
  })

  it('names a meeting link by its meeting and day', () => {
    const key = linkKey.meeting('Team retro #2', '2026-11-27')
    expect(linkView(key, undefined).label).toBe('Team retro #2 · Fri 27 Nov')
  })
})

describe('herdr links of a card', () => {
  const pane = (tabId: string): LinkInfo['pane'] => ({
    workspaceId: 'w1',
    tabId,
    tab: `tab ${tabId}`,
    name: null,
    status: 'idle'
  })
  const info = (key: string, tabId: string): LinkInfo => ({
    key,
    title: null,
    url: null,
    state: null,
    tone: 'neutral',
    quote: null,
    pane: pane(tabId),
    resumable: false
  })
  const session = linkKey.claudeSession('s1')
  const samePane = linkKey.herdrPane('p1')
  const otherPane = linkKey.herdrPane('p2')

  it('leaves out a pane a Claude link of the card opens, and keeps the others', () => {
    const snapshot = {
      links: [info(session, 't1'), info(samePane, 't1'), info(otherPane, 't2')]
    } as BoardSnapshot
    const card = { links: [samePane, session, otherPane] } as Card
    const links = linkViews(snapshot, card)

    expect(links.map((link) => link.key)).toEqual([session, otherPane])
    expect(herdrTab(links)).toBe('tab t1')
  })

  it('says where it is open by the name I gave the pane, else by its tab', () => {
    const named: LinkInfo = { ...info(session, 't1'), pane: { ...pane('t1')!, name: 'unit tests' } }
    expect(linkView(session, named).where).toBe('unit tests')
    expect(linkView(session, info(session, 't1')).where).toBe('tab t1')
  })

  it('leaves out a pane that is not open, but keeps a Claude session that is not', () => {
    const card = { links: [samePane, session] } as Card
    expect(
      linkViews({ links: [] } as unknown as BoardSnapshot, card).map((link) => link.key)
    ).toEqual([session])
  })
})

describe('time by label', () => {
  const context = (bundleId: string): NonNullable<BoardSnapshot['now']>['context'] => ({
    app: { bundleId, name: bundleId },
    windowTitle: null,
    herdr: null,
    repo: null,
    chrome: null,
    private: false
  })
  const snapshot = (bundleId: string): BoardSnapshot =>
    ({
      at: 1_000,
      cards: [],
      timeByLabel: [{ label: 'no-card', ms: 60_000 }],
      now: { context: context(bundleId), label: 'x', kind: 'me', cardId: null, since: 0 },
      settings: { ...DEFAULT_BOARD_SETTINGS, workApps: ['com.tinyspeck.slackmacgap'] }
    }) as unknown as BoardSnapshot

  it('runs on what I am on now as work when it is a work app, and as unknown otherwise', () => {
    expect(labelTimes(snapshot('com.tinyspeck.slackmacgap'), 61_000)).toEqual([
      { key: 'work-no-card', name: 'Work, not linked to a task', ms: 60_000 },
      { key: 'no-card', name: 'Not linked to a task', ms: 60_000 }
    ])
    expect(labelTimes(snapshot('com.spotify.client'), 61_000)).toEqual([
      { key: 'no-card', name: 'Not linked to a task', ms: 120_000 }
    ])
  })
})

describe('links grouped by kind', () => {
  it('lists all links of one kind together, each kind in order of linking within it', () => {
    const keys = [
      linkKey.claudeSession('s1'),
      linkKey.branch('/repo', 'fix/a'),
      linkKey.claudeSession('s2'),
      linkKey.slack('https://example.slack.com/archives/C1/p1764150000000100'),
      linkKey.branch('/repo', 'fix/b'),
      linkKey.ticket('ABC-1'),
      linkKey.claudeSession('s3')
    ]
    const rows = linkRows(keys.map((key) => linkView(key, undefined)))
    expect(rows.map(rowKindName)).toEqual([
      'Claude',
      'Claude',
      'Claude',
      'Slack',
      'Branch',
      'Branch',
      'Jira'
    ])
    expect(rows.map((row) => ('link' in row ? row.link.key : row.group.key))).toEqual([
      keys[0],
      keys[2],
      keys[6],
      keys[3],
      keys[1],
      keys[4],
      keys[5]
    ])
  })
})

describe('a card as a summary', () => {
  const agent = (id: string, status: string | null): ReturnType<typeof linkView> =>
    linkView(linkKey.claudeSession(id), {
      key: linkKey.claudeSession(id),
      title: id,
      url: null,
      state: null,
      tone: 'neutral',
      quote: null,
      pane: status ? { workspaceId: 'w1', tabId: 't1', tab: 'tab', name: null, status } : null,
      resumable: !status
    } as LinkInfo)
  const branch = (name: string): ReturnType<typeof linkView> =>
    linkView(linkKey.branch('/repo', name), undefined)
  const ticket = linkView(linkKey.ticket('ABC-1'), undefined)

  const slack = (channel: string, ts: string): ReturnType<typeof linkView> =>
    linkView(linkKey.slack(`https://x.slack.com/archives/${channel}/p${ts}`), undefined)
  const pr = linkView(linkKey.pr('https://github.com/o/r/pull/7'), undefined)

  it('shows the agents and Slack in one chip each, then each PR and ticket, and nothing else', () => {
    const links = [
      ticket,
      agent('a', 'working'),
      slack('C1', '1764150000000100'),
      branch('fix/a'),
      agent('b', null),
      slack('C1', '1764150000000200'),
      slack('D2', '1764150000000300'),
      pr
    ]
    expect(chipRows(links)).toEqual([
      { agents: { count: 2, title: 'Claude · 2 agents' } },
      { slack: { conversations: 2, title: 'Slack · 2 conversations' } },
      { link: pr },
      { link: ticket }
    ])
  })

  it('names a lone agent and a lone conversation', () => {
    const links = [agent('impl', 'working'), slack('C1', '1'), slack('C1', '2'), branch('fix/a')]
    expect(chipRows(links)).toEqual([
      { agents: { count: 1, title: 'Claude · impl' } },
      { slack: { conversations: 1, title: 'Slack' } }
    ])
  })

  it('folds the branches in the detail pane, and nothing else', () => {
    const links = [agent('a', 'working'), agent('b', null), branch('fix/a'), branch('fix/b')]
    expect(detailRows(links)).toEqual([
      { link: links[0] },
      { link: links[1] },
      { branches: [links[2], links[3]] }
    ])
  })
})
