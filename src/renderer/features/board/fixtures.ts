import {
  DEFAULT_BOARD_SETTINGS,
  boardDay,
  type BoardSnapshot,
  type Card,
  type Span,
  type Topic
} from '@shared/board'

/** 15:40 today, like the demo. */
export const NOW = new Date(new Date().setHours(15, 40, 0, 0)).getTime()

/** A time today. */
export function at(hour: number, minute = 0): number {
  return new Date(new Date(NOW).setHours(hour, minute, 0, 0)).getTime()
}

export function card(id: string, title: string, fields: Partial<Card> = {}): Card {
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
    createdAt: at(9),
    doneAt: null,
    locks: { place: false, title: false, label: false, topic: false },
    ongoing: false,
    topicId: null,
    ...fields
  }
}

export function topic(id: string, name: string, fields: Partial<Topic> = {}): Topic {
  return {
    id,
    name,
    colour: 1,
    createdAt: at(9),
    closedAt: null,
    locks: { name: false, closed: false },
    ...fields
  }
}

export function span(id: string, fields: Partial<Span> & Pick<Span, 'start' | 'end'>): Span {
  return { id, kind: 'me', context: null, label: 'Ghostty', cardId: null, ...fields }
}

export function boardSnapshot(fields: Partial<BoardSnapshot> = {}): BoardSnapshot {
  return {
    date: boardDay(NOW),
    at: NOW,
    health: { state: 'ok', message: null },
    cards: [],
    topics: [],
    trail: [],
    spans: [],
    now: null,
    activity: { state: 'active', since: at(9) },
    timeByCard: [],
    timeByApp: [],
    timeByLabel: [],
    collectors: [],
    links: [],
    reasoner: null,
    settings: DEFAULT_BOARD_SETTINGS,
    ...fields
  }
}
