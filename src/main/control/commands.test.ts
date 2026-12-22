import { describe, expect, it } from 'vitest'
import type { BoardSnapshot, Card, Span } from '@shared/board'
import { runCommand, type CommandActions } from './commands'

function card(id: string, title: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    title,
    column: 'today',
    lane: null,
    colour: 0,
    links: [],
    label: null,
    isAsk: false,
    fromYesterday: false,
    createdAt: 0,
    doneAt: null,
    locks: { place: false, title: false, label: false, topic: false },
    ongoing: false,
    topicId: null,
    ...extra
  }
}

function fakeBoard(
  cards: Card[],
  spans: Span[] = []
): { actions: CommandActions; calls: unknown[][] } {
  const calls: unknown[][] = []
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      calls.push([name, ...args])
    }
  const actions: CommandActions = {
    snapshot: (date) => ({ date, cards, spans }) as unknown as BoardSnapshot,
    addCard: (request) => {
      calls.push(['addCard', request])
      return card('new-card-id', request.title)
    },
    moveCard: record('moveCard'),
    markDone: record('markDone'),
    dismissAsk: record('dismissAsk'),
    renameCard: record('renameCard'),
    linkCard: record('linkCard'),
    unlinkCard: record('unlinkCard'),
    labelCard: record('labelCard'),
    mergeCard: record('mergeCard'),
    linkTime: record('linkTime'),
    unlinkTime: record('unlinkTime'),
    markAway: record('markAway')
  }
  return { actions, calls }
}

const CARDS = [
  card('aaaa1111-x', 'Review PR #54', { label: 'code-review', links: ['ticket:XYZ-1'] }),
  card('bbbb2222-y', 'Write the doc', { column: 'in_progress', lane: 'waiting_me', isAsk: true }),
  card('bbbb3333-z', 'Old work', { column: 'done', doneAt: 1 })
]

describe('daybreak board', () => {
  it('lists open cards by place, and done ones only when asked', () => {
    const { actions } = fakeBoard(CARDS)
    const out = runCommand(['board', 'list'], actions).stdout
    expect(out).toBe(
      'Today\n  aaaa1111  Review PR #54  [code-review]\n\nWaiting for me\n  bbbb2222  Write the doc  [ask]\n'
    )
    expect(runCommand(['board', 'list', '--done'], actions).stdout).toContain('Old work')
  })

  it('lists cards as JSON', () => {
    const { actions } = fakeBoard(CARDS)
    const listed = JSON.parse(runCommand(['board', 'list', '--json'], actions).stdout)
    expect(listed[0]).toEqual({
      id: 'aaaa1111-x',
      title: 'Review PR #54',
      place: 'Today',
      label: 'code-review',
      isAsk: false,
      links: ['ticket:XYZ-1']
    })
  })

  it('adds a card with its place, links and label', () => {
    const { actions, calls } = fakeBoard(CARDS)
    const result = runCommand(
      [
        'board',
        'add',
        'Review',
        'PR #54',
        '--place',
        'waiting-others',
        '--link',
        'https://github.com/o/r/pull/54/files',
        '--link',
        'ABC-12',
        '--label',
        'code-review'
      ],
      actions
    )
    expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining('Waiting on others') })
    expect(calls).toEqual([
      ['addCard', { title: 'Review PR #54', column: 'in_progress', lane: 'waiting_others' }],
      ['linkCard', { cardId: 'new-card-id', key: 'pr:https://github.com/o/r/pull/54' }],
      ['linkCard', { cardId: 'new-card-id', key: 'ticket:ABC-12' }],
      ['labelCard', { cardId: 'new-card-id', label: 'code-review' }]
    ])
  })

  it('checks every link and the label before it adds anything', () => {
    const { actions, calls } = fakeBoard(CARDS)
    const result = runCommand(['board', 'add', 'X', '--link', 'not a link'], actions)
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('Not a link or a ticket key: not a link')
    expect(runCommand(['board', 'add', 'X', '--label', 'nope'], actions).code).toBe(2)
    expect(calls).toEqual([])
  })

  it('finds a card by the start of its id', () => {
    const { actions, calls } = fakeBoard(CARDS)
    expect(runCommand(['board', 'done', 'aaaa'], actions).code).toBe(0)
    expect(calls).toEqual([['markDone', 'aaaa1111-x']])
  })

  it('refuses an id start that is too short or fits several cards', () => {
    const { actions, calls } = fakeBoard(CARDS)
    expect(runCommand(['board', 'done', 'aaa'], actions).stderr).toContain('No card')
    expect(runCommand(['board', 'done', 'bbbb'], actions).stderr).toContain('fits 2 cards')
    expect(calls).toEqual([])
  })

  it('moves a card, and moving to done marks it done', () => {
    const { actions, calls } = fakeBoard(CARDS)
    runCommand(['board', 'move', 'aaaa', 'focused'], actions)
    runCommand(['board', 'move', 'aaaa', 'done'], actions)
    expect(calls).toEqual([
      ['moveCard', { cardId: 'aaaa1111-x', column: 'in_progress', lane: 'focused' }],
      ['markDone', 'aaaa1111-x']
    ])
  })

  it('links, unlinks, labels, renames and dismisses', () => {
    const { actions, calls } = fakeBoard(CARDS)
    runCommand(['board', 'link', 'aaaa', 'ABC-1', 'https://example.com/a'], actions)
    runCommand(['board', 'unlink', 'aaaa', 'ABC-1'], actions)
    runCommand(['board', 'label', 'aaaa', 'none'], actions)
    runCommand(['board', 'rename', 'aaaa', 'New', 'name'], actions)
    runCommand(['board', 'dismiss', 'bbbb2'], actions)
    expect(calls).toEqual([
      ['linkCard', { cardId: 'aaaa1111-x', key: 'ticket:ABC-1' }],
      ['linkCard', { cardId: 'aaaa1111-x', key: 'url:https://example.com/a' }],
      ['unlinkCard', { cardId: 'aaaa1111-x', key: 'ticket:ABC-1' }],
      ['labelCard', { cardId: 'aaaa1111-x', label: null }],
      ['renameCard', { cardId: 'aaaa1111-x', title: 'New name' }],
      ['dismissAsk', 'bbbb2222-y']
    ])
  })

  it('merges cards into the --into card, each once', () => {
    const { actions, calls } = fakeBoard(CARDS)
    const result = runCommand(
      ['board', 'merge', 'bbbb2', 'bbbb3', 'bbbb2', '--into', 'aaaa'],
      actions
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(
      'Merged "Write the doc" into "Review PR #54"\nMerged "Old work" into "Review PR #54"\n'
    )
    expect(calls).toEqual([
      ['mergeCard', { cardId: 'bbbb2222-y', intoId: 'aaaa1111-x' }],
      ['mergeCard', { cardId: 'bbbb3333-z', intoId: 'aaaa1111-x' }]
    ])
  })

  it('refuses a merge with no --into, or into one of the merged cards', () => {
    const { actions, calls } = fakeBoard(CARDS)
    expect(runCommand(['board', 'merge', 'bbbb2'], actions).stderr).toContain('--into <card>')
    expect(runCommand(['board', 'merge', '--into', 'aaaa'], actions).code).toBe(2)
    expect(
      runCommand(['board', 'merge', 'aaaa', '--into', 'aaaa1111-x'], actions).stderr
    ).toContain('into itself')
    expect(calls).toEqual([])
  })

  it('says what went wrong when the Board refuses a change', () => {
    const { actions } = fakeBoard(CARDS)
    actions.markDone = () => {
      throw new Error('Could not change the card (locked)')
    }
    expect(runCommand(['board', 'done', 'aaaa'], actions)).toEqual({
      stdout: '',
      stderr: 'Could not change the card (locked)\n',
      code: 1
    })
  })

  it('shows the manual for an unknown command or a missing argument', () => {
    const { actions } = fakeBoard(CARDS)
    for (const args of [
      ['nope'],
      ['board', 'nope'],
      ['board', 'move', 'aaaa'],
      ['board', 'done', 'aaaa', 'x']
    ]) {
      const result = runCommand(args, actions)
      expect(result.code).toBe(2)
      expect(result.stderr).toContain('Usage: daybreak <group> <command>')
    }
  })

  it('prints the whole manual, with no error, however help is asked for', () => {
    const { actions, calls } = fakeBoard(CARDS)
    for (const args of [
      [],
      ['help'],
      ['--help'],
      ['-h'],
      ['board'],
      ['board', 'help'],
      ['board', '--help'],
      ['board', 'add', '--help'],
      ['board', 'done', 'aaaa', '-h']
    ]) {
      const result = runCommand(args, actions)
      expect(result).toMatchObject({ code: 0, stderr: '' })
      expect(result.stdout).toContain('Usage: daybreak <group> <command>')
      expect(result.stdout).toContain('daybreak board add <title>')
    }
    expect(calls).toEqual([])
  })

  it('takes "help" as a title, and --help after "--" as one too', () => {
    const { actions, calls } = fakeBoard(CARDS)
    runCommand(['board', 'add', 'help'], actions)
    runCommand(['board', 'rename', 'aaaa', '--', '--help'], actions)
    expect(calls).toEqual([
      ['addCard', { title: 'help', column: 'today', lane: null }],
      ['renameCard', { cardId: 'aaaa1111-x', title: '--help' }]
    ])
  })
})

const at = (hour: number, minute: number): number => new Date(2026, 11, 16, hour, minute).getTime()

function stretch(id: string, start: number, end: number | null, extra: Partial<Span> = {}): Span {
  return { id, start, end, kind: 'me', context: null, label: 'Ghostty', cardId: null, ...extra }
}

const SPANS = [
  stretch('s111-aaaa', at(9, 26), at(9, 37), { kind: 'away', label: 'Away' }),
  stretch('s222-bbbb', at(9, 37), at(10, 27), { cardId: 'aaaa1111-x', label: 'Chrome · PR #54' }),
  stretch('s333-cccc', at(10, 27), at(10, 31), { label: 'Screen Sharing' }),
  stretch('a444-dddd', at(9, 40), null, { kind: 'agent', label: 'Claude' })
]

describe('daybreak time', () => {
  const now = (): number => at(11, 0)

  it('lists my stretches today with the task each is on, and no agents', () => {
    const { actions } = fakeBoard(CARDS, SPANS)
    expect(runCommand(['time', 'list'], actions, now).stdout).toBe(
      's111-aaa  09:26–09:37  away\n' +
        's222-bbb  09:37–10:27  on "Review PR #54"  Chrome · PR #54\n' +
        's333-ccc  10:27–10:31  on no task  Screen Sharing\n'
    )
    const listed = JSON.parse(runCommand(['time', 'list', '--json'], actions, now).stdout)
    expect(listed[1]).toMatchObject({ id: 's222-bbbb', cardTitle: 'Review PR #54', kind: 'me' })
  })

  it('puts time on a card, takes it off, or marks it away', () => {
    const { actions, calls } = fakeBoard(CARDS, SPANS)
    expect(runCommand(['time', 'link', 's333', '--to', 'aaaa'], actions, now)).toMatchObject({
      stdout: 'Put 10:27–10:31 on "Review PR #54"\n',
      code: 0
    })
    expect(runCommand(['time', 'unlink', 's222'], actions, now).stdout).toBe(
      'Took 09:37–10:27 off its card\n'
    )
    expect(runCommand(['time', 'away', 's333-cccc'], actions, now).stdout).toBe(
      'Marked 10:27–10:31 as away\n'
    )
    expect(calls).toEqual([
      ['linkTime', { spanId: 's333-cccc', cardId: 'aaaa1111-x' }],
      ['unlinkTime', { spanId: 's222-bbbb' }],
      ['markAway', { spanId: 's333-cccc' }]
    ])
  })

  it("needs --to, and won't take an agent's time", () => {
    const { actions } = fakeBoard(CARDS, SPANS)
    expect(runCommand(['time', 'link', 's333'], actions, now).code).toBe(2)
    expect(runCommand(['time', 'away', 'a444'], actions, now)).toMatchObject({
      code: 1,
      stderr: 'No stretch today with an id starting "a444"\n'
    })
  })

  it('is in the manual', () => {
    expect(runCommand(['help'], fakeBoard([]).actions).stdout).toContain('daybreak time away')
    expect(runCommand(['time'], fakeBoard([]).actions).stdout).toContain('daybreak time list')
  })
})
