import { describe, expect, it } from 'vitest'
import { linkKey, type CalendarAgenda } from '@shared/board'
import { FakeClock } from '../../testSupport'
import type { HelperProcess } from '../mac'
import { testContext } from '../testContext'
import {
  ASKING_ACCESS,
  CALENDAR_FLAG,
  NEEDS_ACCESS,
  NO_CALENDARS,
  createCalendarCollector
} from '.'

const TEN = new Date(2026, 10, 26, 10, 0).getTime()

class FakeHelper implements HelperProcess {
  private lines: ((line: string) => void)[] = []

  constructor(readonly args: string[]) {}

  onLine(listener: (line: string) => void): void {
    this.lines.push(listener)
  }

  onErrorLine(): void {
    // The collector only logs stderr.
  }

  onExit(): void {
    // This fake never exits.
  }

  stop(): void {
    // Nothing runs.
  }

  print(line: object): void {
    for (const listener of this.lines) listener(JSON.stringify(line))
  }
}

function event(title: string, overrides: object = {}): object {
  return {
    id: `${title}@${TEN}`,
    title,
    start: TEN,
    end: TEN + 30 * 60_000,
    allDay: false,
    availability: 'busy',
    cancelled: false,
    myResponse: 'accepted',
    organizer: 'Alice',
    organizedByMe: false,
    attendees: 4,
    meetingLink: 'teams',
    ...overrides
  }
}

function setup(ignoreTitlePatterns: string[] = []): {
  helpers: FakeHelper[]
  ctx: ReturnType<typeof testContext>
  collector: ReturnType<typeof createCalendarCollector>
} {
  const helpers: FakeHelper[] = []
  const collector = createCalendarCollector({
    path: '/helper',
    spawn: (_path, args) => {
      const helper = new FakeHelper(args)
      helpers.push(helper)
      return helper
    },
    prepare: null
  })
  const ctx = testContext({ clock: new FakeClock(TEN), settings: { ignoreTitlePatterns } })
  collector.start(ctx)
  return { helpers, ctx, collector }
}

describe('the calendar input', () => {
  it('says plainly when calendar access is not given, or there are no calendars yet', async () => {
    const { helpers, collector } = setup()
    await Promise.resolve()
    const [helper] = helpers
    expect(helper.args).toEqual([CALENDAR_FLAG])

    helper.print({ type: 'calendar-access', access: 'not-determined' })
    expect(collector.status()).toMatchObject({ state: 'needs-setup', message: ASKING_ACCESS })
    helper.print({ type: 'calendar-access', access: 'denied' })
    expect(collector.status()).toMatchObject({ state: 'needs-setup', message: NEEDS_ACCESS })
    helper.print({ type: 'calendar-access', access: 'write-only' })
    expect(collector.status()).toMatchObject({ state: 'needs-setup', message: NEEDS_ACCESS })

    helper.print({ type: 'calendar-access', access: 'granted' })
    helper.print({ type: 'agenda', day: '2026-11-26', calendars: 0, events: [] })
    expect(collector.status()).toMatchObject({ state: 'needs-setup', message: NO_CALENDARS })

    helper.print({ type: 'agenda', day: '2026-11-26', calendars: 2, events: [event('Standup')] })
    expect(collector.status()).toMatchObject({ state: 'live', message: '1 meeting today' })
  })

  it('sends a changed agenda once, with meeting keys, and keeps private titles out', async () => {
    const { helpers, ctx } = setup(['salary'])
    await Promise.resolve()
    const [helper] = helpers
    const line = {
      type: 'agenda',
      day: '2026-11-26',
      calendars: 2,
      events: [event('Sprint planning'), event('Salary review'), event('Offsite', { allDay: true })]
    }
    helper.print({ type: 'calendar-access', access: 'granted' })
    helper.print(line)
    helper.print(line)

    expect(ctx.kinds('agenda')).toHaveLength(1)
    const [sent] = ctx.kinds('agenda')
    expect(sent.keys).toEqual([linkKey.meeting('Sprint planning', '2026-11-26')])
    const agenda = sent.payload as CalendarAgenda
    expect(agenda.from).toBe('eventkit')
    expect(agenda.events[1]).toMatchObject({ title: '', organizer: null, private: true })
  })
})
