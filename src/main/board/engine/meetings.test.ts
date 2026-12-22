import { describe, expect, it } from 'vitest'
import { linkKey, type Card } from '@shared/board'
import { keysForCard, meetingDay } from './meetings'

const friday = linkKey.meeting('Team retro #2', '2026-11-27')
const monday = linkKey.meeting('Team retro #2', '2026-11-30')
const thread = linkKey.slack('https://example.slack.com/archives/C1/p1764150000000100')
const pr = linkKey.pr('https://github.com/example/app/pull/229')

describe('the keys Claude may give a card', () => {
  it("keeps a meeting off a card of other work, and off another day's meeting card", () => {
    expect(keysForCard([pr], [monday, thread])).toEqual([thread])
    expect(keysForCard([], [thread, monday])).toEqual([thread])
    expect(keysForCard([friday], [monday])).toEqual([])
    expect(keysForCard([friday, thread], [monday])).toEqual([])
  })

  it('gives a new meeting card its one meeting', () => {
    expect(keysForCard([], [monday])).toEqual([monday])
    expect(keysForCard([], [monday, friday])).toEqual([monday])
    expect(keysForCard([monday], [monday])).toEqual([monday])
  })
})

describe("a meeting card's day", () => {
  it('is the latest of its meetings, so an old card that took a new day stays open that day', () => {
    const card = { links: [friday, monday] } as Card
    expect(meetingDay(card)).toBe('2026-11-30')
    expect(meetingDay({ links: [pr] } as Card)).toBeNull()
  })
})
