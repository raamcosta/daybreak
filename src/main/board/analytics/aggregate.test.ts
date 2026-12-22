import { describe, expect, it } from 'vitest'
import type { CalendarEvent, Span } from '@shared/board'
import { buildAnalytics, eachDay, type AnalyticsCard, type AnalyticsInput } from './aggregate'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Local time on a day in November 2026. */
function at(date: number, hour: number, minute = 0): number {
  return new Date(2026, 10, date, hour, minute).getTime()
}

let nextId = 1
function span(
  kind: Span['kind'],
  start: number,
  end: number | null,
  cardId: string | null = null,
  extra: Partial<Span> = {}
): Span {
  return {
    id: `s${nextId++}`,
    start,
    end,
    kind,
    context: null,
    label: 'Ghostty · daybreak',
    cardId,
    ...extra
  }
}

function inApp(name: string): Partial<Span> {
  return {
    context: {
      app: { bundleId: `com.${name}`, name },
      windowTitle: null,
      herdr: null,
      repo: null,
      chrome: null,
      private: false
    }
  }
}

function meeting(
  title: string,
  start: number,
  end: number,
  more: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id: `m-${title}`,
    title,
    start,
    end,
    allDay: false,
    availability: 'busy',
    cancelled: false,
    myResponse: 'accepted',
    organizer: 'Alice',
    organizedByMe: false,
    attendees: 4,
    meetingLink: 'teams',
    private: false,
    ...more
  }
}

const CARDS: AnalyticsCard[] = [
  { id: 'dev', title: 'Dark mode', label: 'development', topicId: null },
  { id: 'review', title: 'Review: #338', label: 'code-review', topicId: null },
  { id: 'bare', title: 'Something', label: null, topicId: null }
]

function input(overrides: Partial<AnalyticsInput>): AnalyticsInput {
  return {
    from: '2026-11-24',
    to: '2026-11-24',
    now: at(25, 12),
    spans: [],
    cards: CARDS,
    topics: [],
    calendar: [],
    runs: [],
    costKeptFrom: '2026-11-01',
    workApps: [],
    ...overrides
  }
}

describe('board analytics by topic', () => {
  it('adds my time up per topic, meeting cards too, with "No topic" never left out', () => {
    const offline = { id: 'onboarding', name: 'Onboarding', colour: 2 }
    const cards: AnalyticsCard[] = [
      { id: 'review', title: 'Review PR #229', label: 'code-review', topicId: 'onboarding' },
      { id: 'sync', title: 'Team sync', label: 'meeting', topicId: 'onboarding' },
      { id: 'other', title: 'Something', label: 'docs', topicId: null },
      { id: 'lost', title: 'In a topic that is gone', label: 'docs', topicId: 'gone' }
    ]
    const result = buildAnalytics(
      input({
        cards,
        topics: [offline],
        spans: [
          span('me', at(24, 9), at(24, 10), 'review'),
          span('me', at(24, 10), at(24, 10, 30), 'sync'),
          span('me', at(24, 10, 30), at(24, 11), 'other'),
          span('me', at(24, 11), at(24, 11, 10), null, inApp('Slack')),
          span('me', at(24, 11, 10), at(24, 11, 15), 'lost'),
          span('private', at(24, 11, 15), at(24, 11, 20)),
          span('agent', at(24, 9), at(24, 9, 20), 'review')
        ]
      })
    )
    const [day] = result.days
    expect(day.mineByTopic).toEqual([
      { topicId: 'onboarding', ms: 90 * MINUTE },
      { topicId: null, ms: 50 * MINUTE }
    ])
    expect(day.agentsByTopic).toEqual([{ topicId: 'onboarding', ms: 20 * MINUTE }])
    expect(result.mineByTopic).toEqual(day.mineByTopic)
    expect(result.topics).toEqual([offline])
    expect(
      result.items.filter((item) => item.topicId === 'onboarding').map((item) => item.title)
    ).toEqual(['Review PR #229', 'Team sync'])
    // Both views count the same minutes.
    const sum = (list: { ms: number }[]): number => list.reduce((total, each) => total + each.ms, 0)
    expect(sum(day.mineByTopic)).toBe(sum(day.mine))
  })
})

describe('board analytics', () => {
  it('adds my time up per card label, with time on no card and on unlabelled cards kept apart', () => {
    const result = buildAnalytics(
      input({
        spans: [
          span('me', at(24, 9), at(24, 10), 'dev'),
          span('me', at(24, 10), at(24, 10, 30), 'review'),
          span('me', at(24, 10, 30), at(24, 11), null, inApp('Slack')),
          span('me', at(24, 11), at(24, 11, 10), 'bare'),
          span('me', at(24, 11, 10), at(24, 11, 15), 'gone', inApp('Finder')),
          span('private', at(24, 11, 15), at(24, 11, 20))
        ]
      })
    )
    const [day] = result.days
    expect(day.mine).toEqual([
      { key: 'development', ms: HOUR },
      { key: 'no-card', ms: 35 * MINUTE },
      { key: 'code-review', ms: 30 * MINUTE },
      { key: 'unlabelled', ms: 10 * MINUTE },
      { key: 'private', ms: 5 * MINUTE }
    ])
    expect(day.activeMs).toBe(2 * HOUR + 20 * MINUTE)
    expect(day.start).toBe(at(24, 9))
    expect(result.mine).toEqual(day.mine)
  })

  it('lists what is behind each label: cards with their time, and time on no card per app', () => {
    const result = buildAnalytics(
      input({
        spans: [
          span('me', at(24, 9), at(24, 10), 'dev'),
          span('me', at(24, 10), at(24, 10, 20), null, inApp('Slack')),
          span('me', at(24, 10, 20), at(24, 10, 30), null, inApp('Chrome')),
          span('me', at(24, 10, 30), at(24, 10, 40), null, inApp('Slack')),
          span('agent', at(24, 9), at(24, 12), 'dev')
        ]
      })
    )
    expect(result.items).toEqual([
      {
        key: 'development',
        cardId: 'dev',
        topicId: null,
        title: 'Dark mode',
        ms: HOUR,
        agentMs: 3 * HOUR
      },
      { key: 'no-card', cardId: null, topicId: null, title: 'Slack', ms: 30 * MINUTE, agentMs: 0 },
      { key: 'no-card', cardId: null, topicId: null, title: 'Chrome', ms: 10 * MINUTE, agentMs: 0 }
    ])
  })

  it('counts time on no card in a work app, or in herdr, as work apart from the rest', () => {
    const herdr: Partial<Span> = {
      context: {
        app: { bundleId: 'com.mitchellh.ghostty', name: 'Ghostty' },
        windowTitle: null,
        herdr: { workspace: 'web', tab: 'notes', pane: 'p1' },
        repo: null,
        chrome: null,
        private: false
      }
    }
    const result = buildAnalytics(
      input({
        workApps: ['com.Slack'],
        spans: [
          span('me', at(24, 10), at(24, 10, 20), null, inApp('Slack')),
          span('me', at(24, 10, 20), at(24, 10, 30), null, inApp('Spotify')),
          span('me', at(24, 10, 30), at(24, 10, 35), null, herdr),
          span('agent', at(24, 10), at(24, 11), null, inApp('Slack'))
        ]
      })
    )
    expect(result.mine).toEqual([
      { key: 'work-no-card', ms: 25 * MINUTE },
      { key: 'no-card', ms: 10 * MINUTE }
    ])
    expect(result.agents).toEqual([{ key: 'no-card', ms: HOUR }])
    expect(result.items.filter((item) => item.key === 'work-no-card')).toEqual([
      {
        key: 'work-no-card',
        cardId: null,
        topicId: null,
        title: 'Slack',
        ms: 20 * MINUTE,
        agentMs: 0
      },
      {
        key: 'work-no-card',
        cardId: null,
        topicId: null,
        title: 'Ghostty',
        ms: 5 * MINUTE,
        agentMs: 0
      }
    ])
  })

  it("counts agents' time per label apart from mine", () => {
    const result = buildAnalytics(
      input({
        spans: [
          span('agent', at(24, 9), at(24, 11), 'dev'),
          span('agent', at(24, 10), at(24, 11), 'review'),
          span('agent', at(24, 10), at(24, 10, 15), null)
        ]
      })
    )
    expect(result.days[0].agents).toEqual([
      { key: 'development', ms: 2 * HOUR },
      { key: 'code-review', ms: HOUR },
      { key: 'no-card', ms: 15 * MINUTE }
    ])
    expect(result.days[0].mine).toEqual([])
    expect(result.days[0].start).toBeNull()
  })

  it('counts my time on no card during a calendar meeting as Meeting, by meeting', () => {
    const result = buildAnalytics(
      input({
        spans: [
          // Half in the daily, half after it.
          span('me', at(24, 9, 45), at(24, 10, 15), null, inApp('Teams')),
          // On a card during a meeting: the card's label wins.
          span('me', at(24, 14), at(24, 14, 30), 'dev'),
          // Sitting still in a meeting.
          span('me', at(24, 15), at(24, 15, 20), null, {
            context: { ...inApp('Teams').context!, app: null, meeting: 'Planning' }
          })
        ],
        calendar: [
          meeting('Daily', at(24, 9, 30), at(24, 10)),
          meeting('Daily', at(24, 9, 30), at(24, 10)),
          meeting('Sync', at(24, 14), at(24, 15)),
          meeting('Declined', at(24, 10), at(24, 11), { myResponse: 'declined' })
        ]
      })
    )
    expect(result.days[0].mine).toEqual([
      { key: 'meeting', ms: 35 * MINUTE },
      { key: 'development', ms: 30 * MINUTE },
      { key: 'no-card', ms: 15 * MINUTE }
    ])
    expect(result.items.filter((item) => item.key === 'meeting')).toEqual([
      {
        key: 'meeting',
        cardId: null,
        topicId: null,
        title: 'Planning',
        ms: 20 * MINUTE,
        agentMs: 0
      },
      { key: 'meeting', cardId: null, topicId: null, title: 'Daily', ms: 15 * MINUTE, agentMs: 0 }
    ])
  })

  it('gives overlapping meetings to the one that started last, and hides private titles', () => {
    const result = buildAnalytics(
      input({
        spans: [span('me', at(24, 10), at(24, 11), null)],
        calendar: [
          meeting('Long', at(24, 10), at(24, 11)),
          meeting('', at(24, 10, 20), at(24, 10, 40), { private: true })
        ]
      })
    )
    expect(result.items).toEqual([
      { key: 'meeting', cardId: null, topicId: null, title: 'Long', ms: 40 * MINUTE, agentMs: 0 },
      {
        key: 'meeting',
        cardId: null,
        topicId: null,
        title: 'Private meeting',
        ms: 20 * MINUTE,
        agentMs: 0
      }
    ])
  })

  it('starts each day at 07:00, and counts away time only from my first moment at the Mac', () => {
    const result = buildAnalytics(
      input({
        spans: [
          span('away', at(23, 22), at(24, 8, 30)),
          span('me', at(24, 2), at(24, 2, 5), null),
          span('agent', at(24, 6), at(24, 8), 'dev'),
          span('me', at(24, 8, 30), at(24, 9), 'dev'),
          span('away', at(24, 9), at(24, 9, 20)),
          span('me', at(24, 9, 20), at(24, 10), 'dev')
        ]
      })
    )
    const [day] = result.days
    expect(day.start).toBe(at(24, 8, 30))
    expect(day.mine).toEqual([{ key: 'development', ms: 70 * MINUTE }])
    expect(day.agents).toEqual([{ key: 'development', ms: HOUR }])
    expect(day.awayMs).toBe(20 * MINUTE)
  })

  it('splits spans across days, runs open spans up to now, and leaves later days empty', () => {
    const result = buildAnalytics(
      input({
        from: '2026-11-24',
        to: '2026-11-26',
        now: at(25, 12),
        spans: [span('agent', at(24, 20), at(25, 9), 'dev'), span('me', at(25, 11), null, 'review')]
      })
    )
    expect(result.days.map((day) => day.day)).toEqual(['2026-11-24', '2026-11-25', '2026-11-26'])
    expect(result.days[0].agents).toEqual([{ key: 'development', ms: 4 * HOUR }])
    expect(result.days[1].agents).toEqual([{ key: 'development', ms: 2 * HOUR }])
    expect(result.days[1].mine).toEqual([{ key: 'code-review', ms: HOUR }])
    expect(result.days[2]).toMatchObject({ mine: [], agents: [], activeMs: 0, start: null })
    expect(result.agents).toEqual([{ key: 'development', ms: 6 * HOUR }])
  })

  it("adds up each day's Claude cost, with no cost for days whose runs are no longer kept", () => {
    const result = buildAnalytics(
      input({
        from: '2026-11-23',
        to: '2026-11-25',
        costKeptFrom: '2026-11-24',
        runs: [
          { at: at(23, 10), costUsd: 9 },
          { at: at(24, 10), costUsd: 0.25 },
          { at: at(24, 23, 59), costUsd: 0.5 },
          { at: at(24, 23, 59), costUsd: null }
        ]
      })
    )
    expect(result.days.map((day) => day.costUsd)).toEqual([null, 0.75, 0])
    expect(result.costKeptFrom).toBe('2026-11-24')
  })
})

describe('eachDay', () => {
  it('lists every day of a range, across a month end', () => {
    expect(eachDay('2026-11-29', '2026-12-02')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02'
    ])
    expect(eachDay('2026-11-29', '2026-11-29')).toEqual(['2026-11-29'])
  })
})
