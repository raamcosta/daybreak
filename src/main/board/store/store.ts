import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import { z } from 'zod'
import {
  type InspectTrailEntry,
  BoardEvent,
  BoardSettings,
  BoardSettingsPatch,
  CARD_COLOURS,
  CardLabel,
  Context,
  DEFAULT_BOARD_SETTINGS,
  boardDay,
  dayRange,
  type Actor,
  type Card,
  type CardLocks,
  type Column,
  type ContextInput,
  type EventSource,
  type LabelTime,
  type Lane,
  type Span,
  type SpanKind,
  type TrailEntry,
  type Topic,
  type ClaudeRunRecord,
  type ClaudeRunStatus,
  type ClaudeUseTotal,
  DayRecord,
  Decision,
  HISTORY_DAYS,
  type DecisionInput
} from '@shared/board'
import { timeByLabel } from '../summary'

const CLAUDE_RUN_STATUSES: readonly ClaudeRunStatus[] = ['ok', 'failed', 'skipped']

interface ClaudeRunRow {
  at: number
  kind: string
  model: string
  duration_ms: number | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: number | null
  status: string
}
import { inTransaction, openDatabase, openMemoryDatabase } from './db'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Raw events and the decision log are kept this long, for replaying past
 * days; spans, cards, the trail and the saved day boards are kept forever.
 */
export const EVENT_RETENTION_DAYS = HISTORY_DAYS
/** Claude runs are kept as long as events: they are small, and good for comparing months. */
export const CLAUDE_RUN_RETENTION_DAYS = HISTORY_DAYS
/** The `getMeta` key for where merged cards went. */
const MERGED_KEY = 'mergedCards'
const MERGED_KEEP_MS = 60 * DAY_MS
const MergedCards = z.record(z.string(), z.object({ into: z.string(), at: z.number() }))

/** Who asks for a card change, and why. The reason goes into the card's trail. */
export interface ChangeBy {
  actor: Actor
  reason: string
  eventIds?: string[]
  /**
   * A fact, not a guess (a PR merged, a ticket done, a goal I removed). It
   * may move a card to Done even when I locked its place, and dismiss a card
   * that is not an ask.
   */
  fact?: boolean
  /**
   * Part of an AI plan I asked for and applied. My locks keep the AI from
   * undoing my edits on its own, not from doing what I asked, so they don't
   * stop it. It sets no locks: it is still the AI's change.
   */
  asked?: boolean
}

/** Whether my locks let this change through: mine, or one I asked the AI for. */
export function passesLocks(by: ChangeBy): boolean {
  return by.actor === 'you' || by.asked === true
}

export type ChangeRefusal = 'locked' | 'missing' | 'not-an-ask'

/** Rules and the reasoner get a refusal back instead of an error: a locked field is normal. */
export type ChangeResult = { ok: true; card: Card } | { ok: false; refused: ChangeRefusal }

/** What a topic change gets back; like a card's, a locked field is a refusal, not an error. */
export type TopicResult = { ok: true; topic: Topic } | { ok: false; refused: ChangeRefusal }

export interface NewTopic {
  /** Unset: a new id (see `createTopic`). */
  id?: string
  name: string
}

export interface NewCard {
  /** Unset: a new id (see `createCard`). */
  id?: string
  title: string
  column?: Column
  lane?: Lane | null
  links?: string[]
  isAsk?: boolean
  label?: CardLabel | null
}

export interface NewSpan {
  id?: string
  start: number
  end?: number | null
  kind: SpanKind
  context?: ContextInput | null
  label: string
  cardId?: string | null
}

export type SpanPatch = Partial<Pick<Span, 'start' | 'end' | 'kind' | 'label' | 'cardId'>> & {
  context?: ContextInput | null
}

interface CardRow {
  id: string
  title: string
  col: Column
  lane: Lane | null
  colour: number
  is_ask: number
  created_at: number
  updated_at: number
  done_at: number | null
  dismissed_at: number | null
  lock_place: number
  placed_at: number | null
  lock_title: number
  label: string | null
  lock_label: number
  ongoing: number
  /** Where it sorts in its place; null: when it was made. */
  sort_at: number | null
  topic_id: string | null
  lock_topic: number
}

interface TopicRow {
  id: string
  name: string
  colour: number
  created_at: number
  updated_at: number
  closed_at: number | null
  lock_name: number
  lock_closed: number
}

interface SpanRow {
  id: string
  start_at: number
  end_at: number | null
  kind: SpanKind
  context: string | null
  label: string
  card_id: string | null
}

interface EventRow {
  id: string
  source: string
  kind: string
  ts: number
  payload: string
  keys: string
}

interface DecisionRow {
  ts: number
  actor: string
  card_id: string
  links: string
  reason: string | null
  asked: number
  change: string
}

interface TrailRow {
  card_id: string
  ts: number
  actor: Actor
  text: string
  event_ids: string
}

/**
 * The Board's SQLite database: events, spans, cards with their links and
 * locks, the trail, settings and small state. Synchronous, like `node:sqlite`.
 *
 * Card changes go through methods that take a `ChangeBy`. A change by me
 * (`you`) always applies and locks the field. Any other actor is refused on
 * a locked field, and every applied change writes a trail entry.
 */
export class BoardStore {
  // Preparing a statement costs more than running it, and the engine runs the same few all day.
  private readonly statements = new Map<string, StatementSync>()
  /** The event whose handling makes the next rule cards, and how many it made so far. */
  private idAnchor: string | null = null
  private idCount = 0
  private topicCount = 0

  private constructor(
    private readonly db: DatabaseSync,
    readonly dataDir: string,
    private readonly now: () => number
  ) {}

  /** Opens (or makes) `<dataDir>/board.db`. Throws when the database can't be opened. */
  static open(dataDir: string, now: () => number): BoardStore {
    return new BoardStore(openDatabase(dataDir, now), dataDir, now)
  }

  /** A store in memory only, with no folder: for replaying past days. */
  static memory(now: () => number): BoardStore {
    return new BoardStore(openMemoryDatabase(now), '', now)
  }

  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  /** Runs several changes as one: all of them are saved, or none. */
  transaction<T>(work: () => T): T {
    return inTransaction(this.db, work)
  }

  // ---------- Events ----------

  /** Stores events, once per id. Returns only the ones that were new. */
  appendEvents(events: BoardEvent[]): BoardEvent[] {
    const insert = this.sql(
      'INSERT OR IGNORE INTO events (id, source, kind, ts, payload, keys) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const insertKey = this.sql('INSERT OR IGNORE INTO event_keys (event_id, key) VALUES (?, ?)')
    return this.transaction(() => {
      const added: BoardEvent[] = []
      for (const raw of events) {
        const event = BoardEvent.parse(raw)
        const result = insert.run(
          event.id,
          event.source,
          event.kind,
          event.ts,
          JSON.stringify(event.payload ?? null),
          JSON.stringify(event.keys)
        )
        if (Number(result.changes) === 0) continue
        for (const key of event.keys) insertKey.run(event.id, key)
        added.push(event)
      }
      return added
    })
  }

  /** Events at or after `ts`, oldest first. */
  eventsSince(ts: number, limit = 10_000): BoardEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE ts >= ? ORDER BY ts, id LIMIT ?')
      .all(ts, limit) as unknown as EventRow[]
    return rows.map(eventFromRow)
  }

  /** Where the event log ends now, to read on from with `eventsAfterRow`. */
  lastEventRow(): number {
    const row = this.sql('SELECT max(rowid) AS row FROM events').get() as {
      row: number | null
    }
    return row.row ?? 0
  }

  /**
   * The newest `limit` events stored after `row`, oldest first. By when they were stored,
   * not their time: a Slack poll stores messages written minutes before.
   */
  eventsAfterRow(row: number, limit: number): BoardEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE rowid > ? ORDER BY rowid DESC LIMIT ?')
      .all(row, limit) as unknown as EventRow[]
    return rows.reverse().map(eventFromRow)
  }

  /** The newest `limit` events at or after `ts`, oldest first. */
  latestEventsSince(ts: number, limit: number): BoardEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE ts >= ? ORDER BY ts DESC, id DESC LIMIT ?')
      .all(ts, limit) as unknown as EventRow[]
    return rows.map(eventFromRow).reverse()
  }

  /** Up to `limit` events stored after `row`, in the order they were stored, with their place. */
  eventsInStoredOrder(row: number, limit: number): { row: number; event: BoardEvent }[] {
    const rows = this.db
      .prepare('SELECT rowid AS row, * FROM events WHERE rowid > ? ORDER BY rowid LIMIT ?')
      .all(row, limit) as unknown as (EventRow & { row: number })[]
    return rows.map((each) => ({ row: each.row, event: eventFromRow(each) }))
  }

  /** The time of the first event stored, or null when there is none. */
  firstEventTime(): number | null {
    const row = this.sql('SELECT ts FROM events ORDER BY rowid LIMIT 1').get() as
      { ts: number } | undefined
    return row?.ts ?? null
  }

  /** The newest event of this source and kind at or after `ts`, or null. */
  latestEvent(source: EventSource, kind: string, sinceTs: number): BoardEvent | null {
    const row = this.db
      .prepare(
        'SELECT * FROM events WHERE source = ? AND kind = ? AND ts >= ? ORDER BY ts DESC, id DESC LIMIT 1'
      )
      .get(source, kind, sinceTs) as EventRow | undefined
    return row ? eventFromRow(row) : null
  }

  /** The newest event with this link key from this source (and one of these kinds), or null. */
  latestEventWithKey(
    key: string,
    from: { source: EventSource; kinds: readonly string[] }
  ): BoardEvent | null {
    const marks = from.kinds.map(() => '?').join(', ')
    // CROSS JOIN makes SQLite start from the key. Left to choose, it reads every event of the
    // source, which made each snapshot take over a second.
    const row = this.sql(
      `SELECT e.* FROM event_keys k CROSS JOIN events e ON e.id = k.event_id
       WHERE k.key = ? AND e.source = ? AND e.kind IN (${marks})
       ORDER BY e.ts DESC, e.id DESC LIMIT 1`
    ).get(key, from.source, ...from.kinds) as EventRow | undefined
    return row ? eventFromRow(row) : null
  }

  /** The newest `limit` events of this source and kind whose payload `field` is `value`, newest first. */
  eventsWithField(
    source: EventSource,
    kind: string,
    field: string,
    value: string | number,
    limit: number
  ): BoardEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE source = ? AND kind = ? AND json_extract(payload, ?) = ?
         ORDER BY ts DESC, id DESC LIMIT ?`
      )
      .all(source, kind, `$.${field}`, value, limit) as unknown as EventRow[]
    return rows.map(eventFromRow)
  }

  /** Events of this source and kind whose payload `day` is from `from` to `to`, newest first. */
  eventsForDays(source: EventSource, kind: string, from: string, to: string): BoardEvent[] {
    const rows = this.sql(
      `SELECT * FROM events WHERE source = ? AND kind = ?
       AND json_extract(payload, '$.day') BETWEEN ? AND ? ORDER BY ts DESC, id DESC`
    ).all(source, kind, from, to) as unknown as EventRow[]
    return rows.map(eventFromRow)
  }

  /** Events with this link key, oldest first. */
  eventsWithKey(key: string, sinceTs = 0): BoardEvent[] {
    const rows = this.db
      .prepare(
        `SELECT e.* FROM events e JOIN event_keys k ON k.event_id = e.id
         WHERE k.key = ? AND e.ts >= ? ORDER BY e.ts, e.id`
      )
      .all(key, sinceTs) as unknown as EventRow[]
    return rows.map(eventFromRow)
  }

  // ---------- Spans ----------

  insertSpan(input: NewSpan): Span {
    const span: Span = {
      id: input.id ?? randomUUID(),
      start: input.start,
      end: input.end ?? null,
      kind: input.kind,
      context: input.context ? Context.parse(input.context) : null,
      label: input.label,
      cardId: input.cardId ?? null
    }
    this.db
      .prepare(
        'INSERT INTO spans (id, start_at, end_at, kind, context, label, card_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        span.id,
        span.start,
        span.end,
        span.kind,
        span.context ? JSON.stringify(span.context) : null,
        span.label,
        span.cardId
      )
    return span
  }

  getSpan(id: string): Span | null {
    const row = this.sql('SELECT * FROM spans WHERE id = ?').get(id) as unknown as
      SpanRow | undefined
    return row ? spanFromRow(row) : null
  }

  /** I took this time off its card: only I may put it on one again. */
  isKeptOff(id: string): boolean {
    const row = this.sql('SELECT kept_off FROM spans WHERE id = ?').get(id) as
      { kept_off: number } | undefined
    return row?.kept_off === 1
  }

  /**
   * Stretches of my time that were away from the Mac, though it saw me there
   * (a screen share, a video left playing). They become away, as if I had been.
   * Each card that had some of the time says so in its trail.
   */
  markAway(spanIds: string[], by: ChangeBy): void {
    this.transaction(() => {
      const losing = new Set<string>()
      for (const spanId of spanIds) {
        const span = this.getSpan(spanId)
        if (!span) continue
        if (span.cardId) losing.add(span.cardId)
        this.updateSpan(spanId, { kind: 'away', context: null, label: 'Away', cardId: null })
        this.sql('UPDATE spans SET kept_off = 0 WHERE id = ?').run(spanId)
      }
      for (const cardId of losing) this.change(cardId, by, null, () => {})
    })
  }

  /** null when there is no such span. */
  updateSpan(id: string, patch: SpanPatch): Span | null {
    const current = this.getSpan(id)
    if (!current) return null
    const { context, ...rest } = patch
    const next: Span = {
      ...current,
      ...rest,
      context: context === undefined ? current.context : context && Context.parse(context)
    }
    this.db
      .prepare(
        'UPDATE spans SET start_at = ?, end_at = ?, kind = ?, context = ?, label = ?, card_id = ? WHERE id = ?'
      )
      .run(
        next.start,
        next.end,
        next.kind,
        next.context ? JSON.stringify(next.context) : null,
        next.label,
        next.cardId,
        id
      )
    return next
  }

  closeSpan(id: string, end: number): Span | null {
    return this.updateSpan(id, { end })
  }

  /** Spans still going (mine and agents'), oldest first. */
  openSpans(): Span[] {
    const rows = this.db
      .prepare('SELECT * FROM spans WHERE end_at IS NULL ORDER BY start_at')
      .all() as unknown as SpanRow[]
    return rows.map(spanFromRow)
  }

  /** Spans that overlap `[start, end)`, oldest first. Open spans count as going on now. */
  spansBetween(start: number, end: number): Span[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM spans WHERE start_at < ? AND (end_at IS NULL OR end_at > ?) ORDER BY start_at, id'
      )
      .all(end, start) as unknown as SpanRow[]
    return rows.map(spanFromRow)
  }

  /** My time per card label within `[start, end)`; open spans run up to `now`. */
  labelTime(start: number, end: number, now: number): LabelTime[] {
    const labels = new Map<string, CardLabel | null | undefined>()
    const labelOf = (id: string): CardLabel | null | undefined => {
      if (!labels.has(id)) {
        const row = this.cardRow(id)
        labels.set(id, row ? (CardLabel.safeParse(row.label).data ?? null) : undefined)
      }
      return labels.get(id)
    }
    return timeByLabel(
      this.spansBetween(start, end),
      start,
      end,
      now,
      labelOf,
      this.settings().workApps
    )
  }

  /** Whether any span on this card overlaps `[start, end)`. */
  hasSpanOn(cardId: string, start: number, end: number): boolean {
    return (
      this.db
        .prepare(
          'SELECT 1 FROM spans WHERE card_id = ? AND start_at < ? AND (end_at IS NULL OR end_at > ?) LIMIT 1'
        )
        .get(cardId, end, start) !== undefined
    )
  }

  /** Spans that overlap a local day, `YYYY-MM-DD`. */
  spansForDay(day: string): Span[] {
    const { start, end } = dayRange(day)
    return this.spansBetween(start, end)
  }

  // ---------- Cards ----------

  /** `day` sets `fromYesterday`; unset: today. */
  getCard(id: string, day?: string): Card | null {
    const row = this.cardRow(id)
    return row ? this.cardFromRow(row, this.dayStart(day)) : null
  }

  /** Cards not done, and cards done on this day. Dismissed cards are left out. */
  cardsForDay(day: string): Card[] {
    const { start, end } = dayRange(day)
    const rows = this.db
      .prepare(
        `SELECT * FROM cards WHERE dismissed_at IS NULL AND created_at < ?
         AND (col != 'done' OR (done_at >= ? AND done_at < ?))
         ORDER BY COALESCE(sort_at, created_at), rowid`
      )
      .all(end, start, end) as unknown as CardRow[]
    return this.cardsFromRows(rows, start)
  }

  /** Cards not done and not dismissed, e.g. for the reasoner. */
  openCards(): Card[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM cards WHERE dismissed_at IS NULL AND col != 'done' ORDER BY COALESCE(sort_at, created_at), rowid"
      )
      .all() as unknown as CardRow[]
    return this.cardsFromRows(rows, this.dayStart())
  }

  /** Done and dismissed cards, the most recently closed first, with when each was dismissed. */
  closedCards(limit: number): { card: Card; dismissedAt: number | null }[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM cards WHERE dismissed_at IS NOT NULL OR col = 'done'
         ORDER BY coalesce(dismissed_at, done_at, updated_at) DESC, rowid DESC LIMIT ?`
      )
      .all(limit) as unknown as CardRow[]
    return rows.map((row) => ({
      card: this.cardFromRow(row, this.dayStart()),
      dismissedAt: row.dismissed_at
    }))
  }

  /** Cards (not dismissed) that have this link key. */
  cardsWithKey(key: string): Card[] {
    const rows = this.db
      .prepare(
        `SELECT c.* FROM cards c JOIN card_links l ON l.card_id = c.id
         WHERE l.key = ? AND c.dismissed_at IS NULL ORDER BY c.created_at, c.rowid`
      )
      .all(key) as unknown as CardRow[]
    return this.cardsFromRows(rows, this.dayStart())
  }

  /** When each dismissed card with this link key was dismissed, newest first. */
  dismissedWithKey(key: string): { id: string; dismissedAt: number }[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.dismissed_at FROM cards c JOIN card_links l ON l.card_id = c.id
         WHERE l.key = ? AND c.dismissed_at IS NOT NULL ORDER BY c.dismissed_at DESC`
      )
      .all(key) as unknown as { id: string; dismissed_at: number }[]
    return rows.map((row) => ({ id: row.id, dismissedAt: row.dismissed_at }))
  }

  /** The card a merged card's work went to, following later merges; null if it was not merged. */
  mergedInto(id: string): string | null {
    const merges = this.getMeta(MERGED_KEY, MergedCards) ?? {}
    let current = id
    for (let hops = 0; hops < 20 && merges[current]; hops++) current = merges[current].into
    return current === id ? null : current
  }

  /**
   * Cards made from now on by rules and events take their ids from this event.
   * A replay of the same events then makes the same ids, so what I or Claude
   * did to a card can find it again.
   */
  setIdAnchor(eventId: string): void {
    if (eventId === this.idAnchor) return
    this.idAnchor = eventId
    this.idCount = 0
    this.topicCount = 0
  }

  /**
   * Rule and event cards get an id from the anchor event and a count; mine
   * and Claude's are random, and kept as they are by the decision log.
   */
  createCard(input: NewCard, by: ChangeBy): Card {
    return this.transaction(() => {
      const now = this.now()
      const id = input.id ?? this.newCardId(by.actor, now)
      const count = this.sql('SELECT COUNT(*) AS n FROM cards').get() as { n: number }
      const column = input.column ?? 'today'
      const mine = by.actor === 'you'
      const pinned =
        mine &&
        !['focused', 'ongoing', 'parked'].includes(laneFor(column, input.lane ?? null) ?? '')
      this.db
        .prepare(
          `INSERT INTO cards (id, title, col, lane, colour, is_ask, created_at, updated_at,
           done_at, dismissed_at, lock_place, placed_at, lock_title, label,
           lock_label, ongoing)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.title.trim(),
          column,
          laneFor(column, input.lane ?? null),
          Number(count.n) % CARD_COLOURS,
          input.isAsk && !mine ? 1 : 0,
          now,
          now,
          column === 'done' ? now : null,
          pinned ? 1 : 0,
          mine ? now : null,
          mine ? 1 : 0,
          input.label ?? null,
          mine && input.label ? 1 : 0,
          laneFor(column, input.lane ?? null) === 'ongoing' ? 1 : 0
        )
      this.insertLinks(id, input.links ?? [])
      this.appendTrail({
        cardId: id,
        ts: now,
        actor: by.actor,
        text: by.reason,
        eventIds: by.eventIds ?? []
      })
      return this.mustGetCard(id)
    })
  }

  /** Puts a card from a saved day board back as it was, links and locks too. Writes no trail. */
  importCard(card: Card, sortAt: number): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO cards (id, title, col, lane, colour, is_ask, created_at, updated_at,
         done_at, dismissed_at, lock_place, placed_at, lock_title, label, lock_label,
         ongoing, sort_at, topic_id, lock_topic)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        card.id,
        card.title,
        card.column,
        card.lane,
        card.colour,
        card.isAsk ? 1 : 0,
        card.createdAt,
        card.createdAt,
        card.doneAt,
        card.locks.place ? 1 : 0,
        // The saved board had already weighed everything before this moment.
        card.locks.place ? this.now() : null,
        card.locks.title ? 1 : 0,
        card.label,
        card.locks.label ? 1 : 0,
        card.ongoing ? 1 : 0,
        sortAt,
        card.topicId,
        card.locks.topic ? 1 : 0
      )
    this.insertLinks(card.id, card.links)
  }

  // ---------- Topics ----------

  /**
   * Like cards: a topic made by the rules gets its id from the event being
   * handled, so a replay makes the same id; mine and Claude's are random and
   * kept by the decision log. A topic I make has its name locked.
   */
  createTopic(input: NewTopic, by: ChangeBy): Topic {
    const now = this.now()
    const id = input.id ?? this.newTopicId(by.actor, now)
    const count = this.sql('SELECT COUNT(*) AS n FROM topics').get() as { n: number }
    this.db
      .prepare(
        `INSERT INTO topics (id, name, colour, created_at, updated_at, closed_at, lock_name, lock_closed)
         VALUES (?, ?, ?, ?, ?, NULL, ?, 0)`
      )
      .run(
        id,
        input.name.trim(),
        Number(count.n) % CARD_COLOURS,
        now,
        now,
        by.actor === 'you' ? 1 : 0
      )
    return this.mustGetTopic(id)
  }

  /** Puts a topic from a saved day board back as it was. */
  importTopic(topic: Topic): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO topics (id, name, colour, created_at, updated_at, closed_at, lock_name, lock_closed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        topic.id,
        topic.name,
        topic.colour,
        topic.createdAt,
        topic.createdAt,
        topic.closedAt,
        topic.locks.name ? 1 : 0,
        topic.locks.closed ? 1 : 0
      )
  }

  getTopic(id: string): Topic | null {
    const row = this.sql('SELECT * FROM topics WHERE id = ?').get(id) as TopicRow | undefined
    return row ? topicFromRow(row) : null
  }

  /** Topics not closed, oldest first. */
  openTopics(): Topic[] {
    const rows = this.sql(
      'SELECT * FROM topics WHERE closed_at IS NULL ORDER BY created_at, rowid'
    ).all() as unknown as TopicRow[]
    return rows.map(topicFromRow)
  }

  /** Topics closed at or after `since`, newest first. */
  closedTopics(since: number): Topic[] {
    const rows = this.sql(
      'SELECT * FROM topics WHERE closed_at >= ? ORDER BY closed_at DESC, rowid DESC'
    ).all(since) as unknown as TopicRow[]
    return rows.map(topicFromRow)
  }

  /** These topics, oldest first; missing ids are left out. */
  topicsById(ids: Iterable<string>): Topic[] {
    const rows = this.sql(
      'SELECT * FROM topics WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid'
    ).all(JSON.stringify([...new Set(ids)])) as unknown as TopicRow[]
    return rows.map(topicFromRow)
  }

  /** The topic's cards that are not dismissed, done ones too, oldest first. */
  topicCardIds(topicId: string): string[] {
    const rows = this.sql(
      'SELECT id FROM cards WHERE topic_id = ? AND dismissed_at IS NULL ORDER BY created_at, rowid'
    ).all(topicId) as { id: string }[]
    return rows.map((row) => row.id)
  }

  /** How many cards, not dismissed, are in the topic. */
  topicCardCount(topicId: string): number {
    const row = this.sql(
      'SELECT COUNT(*) AS n FROM cards WHERE topic_id = ? AND dismissed_at IS NULL'
    ).get(topicId) as { n: number }
    return Number(row.n)
  }

  renameTopic(id: string, name: string, by: ChangeBy): TopicResult {
    return this.topicChange(id, by, 'lock_name', () => {
      this.sql('UPDATE topics SET name = ?, lock_name = MAX(lock_name, ?) WHERE id = ?').run(
        name.trim(),
        by.actor === 'you' ? 1 : 0,
        id
      )
    })
  }

  /** Closes it (`closed`) or opens it again. Its cards keep it. */
  setTopicClosed(id: string, closed: boolean, by: ChangeBy): TopicResult {
    return this.topicChange(id, by, by.fact ? null : 'lock_closed', () => {
      const row = this.sql('SELECT closed_at FROM topics WHERE id = ?').get(id) as {
        closed_at: number | null
      }
      const closedAt = closed ? (row.closed_at ?? this.now()) : null
      this.sql(
        'UPDATE topics SET closed_at = ?, lock_closed = MAX(lock_closed, ?) WHERE id = ?'
      ).run(closedAt, by.actor === 'you' ? 1 : 0, id)
    })
  }

  /** Puts the card in a topic (null: out of any). Refused for a topic that doesn't exist or is closed, unless I do it. */
  setCardTopic(cardId: string, topicId: string | null, by: ChangeBy): ChangeResult {
    if (topicId !== null) {
      const topic = this.getTopic(topicId)
      if (!topic || (topic.closedAt !== null && !passesLocks(by))) {
        return { ok: false, refused: 'missing' }
      }
    }
    return this.change(cardId, by, 'topic', () => {
      this.sql('UPDATE cards SET topic_id = ?, lock_topic = MAX(lock_topic, ?) WHERE id = ?').run(
        topicId,
        by.actor === 'you' ? 1 : 0,
        cardId
      )
    })
  }

  private topicChange(
    id: string,
    by: ChangeBy,
    lock: 'lock_name' | 'lock_closed' | null,
    work: () => void
  ): TopicResult {
    return this.transaction((): TopicResult => {
      const row = this.sql('SELECT * FROM topics WHERE id = ?').get(id) as TopicRow | undefined
      if (!row) return { ok: false, refused: 'missing' }
      if (lock && !passesLocks(by) && row[lock]) return { ok: false, refused: 'locked' }
      work()
      this.sql('UPDATE topics SET updated_at = ? WHERE id = ?').run(this.now(), id)
      return { ok: true, topic: this.mustGetTopic(id) }
    })
  }

  private mustGetTopic(id: string): Topic {
    const topic = this.getTopic(id)
    if (!topic) throw new Error(`No topic ${id}`)
    return topic
  }

  private newTopicId(actor: Actor, now: number): string {
    if (actor === 'you' || actor === 'claude') return randomUUID()
    const anchor = this.idAnchor ?? `at:${now}`
    for (;;) {
      const id = `t-${createHash('sha256').update(`${anchor}#topic${this.topicCount++}`).digest('hex').slice(0, 24)}`
      if (!this.getTopic(id)) return id
    }
  }

  renameCard(id: string, title: string, by: ChangeBy): ChangeResult {
    return this.change(id, by, 'title', () => {
      this.db
        .prepare('UPDATE cards SET title = ?, lock_title = MAX(lock_title, ?) WHERE id = ?')
        .run(title.trim(), by.actor === 'you' ? 1 : 0, id)
    })
  }

  setLabel(id: string, label: CardLabel | null, by: ChangeBy): ChangeResult {
    return this.change(id, by, 'label', () => {
      this.db
        .prepare('UPDATE cards SET label = ?, lock_label = MAX(lock_label, ?) WHERE id = ?')
        .run(label, by.actor === 'you' ? 1 : 0, id)
    })
  }

  /**
   * In "In progress" a card always has a lane (Waiting for me when none is
   * given); elsewhere none. Focused is never place-locked: it follows what
   * I'm on, so a card I put there can still be moved out, and a card leaving
   * it has no lock.
   */
  moveCard(id: string, column: Column, lane: Lane | null, by: ChangeBy): ChangeResult {
    const factToDone = by.fact === true && column === 'done'
    const before = this.cardRow(id)
    const leavingFocused = before?.lane === 'focused'
    const to = laneFor(column, lane)
    // Ongoing and Parked are homes, not pins: focus and Claude still take the card out when I work on it.
    const unpinned = to === 'focused' || to === 'ongoing' || to === 'parked'
    return this.change(id, by, factToDone || leavingFocused ? null : 'place', () => {
      const row = this.mustGetRow(id)
      const doneAt = column === 'done' ? (row.col === 'done' ? row.done_at : this.now()) : null
      const mine = by.actor === 'you'
      // Past the check, a move not by me found no lock, or one that news or time ended.
      const keep = !mine && factToDone && this.placeLocked(row)
      // A done ask was mine after all: it must not ask to be kept or dismissed any more.
      const isAsk = column === 'done' ? 0 : row.is_ask
      // Focused and Agents working are passing through: the card keeps its home.
      const ongoing = to === 'ongoing' ? 1 : to === 'focused' || to === 'agents' ? row.ongoing : 0
      this.db
        .prepare(
          `UPDATE cards SET col = ?, lane = ?, done_at = ?, lock_place = ?, placed_at = ?,
           is_ask = ?, ongoing = ? WHERE id = ?`
        )
        .run(
          column,
          to,
          doneAt,
          (mine && !unpinned) || keep ? 1 : 0,
          mine ? this.now() : keep ? row.placed_at : null,
          isAsk,
          ongoing,
          id
        )
    })
  }

  /** Puts the card last in its place. */
  sendToBottom(id: string, by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      const { last } = this.db
        .prepare('SELECT MAX(COALESCE(sort_at, created_at)) AS last FROM cards')
        .get() as { last: number | null }
      this.db
        .prepare('UPDATE cards SET sort_at = ? WHERE id = ?')
        .run(Math.max(last ?? 0, this.now()) + 1, id)
    })
  }

  /**
   * Moves the card to the place if it is elsewhere, then puts it just before
   * `beforeId` there, or last when `beforeId` is null or not in that place.
   */
  placeCard(
    id: string,
    column: Column,
    lane: Lane | null,
    beforeId: string | null,
    by: ChangeBy
  ): ChangeResult {
    return this.transaction((): ChangeResult => {
      const row = this.cardRow(id)
      const to = laneFor(column, lane)
      const result =
        row && row.col === column && row.lane === to
          ? this.change(id, by, null, () => {})
          : this.moveCard(id, column, lane, by)
      if (result.ok && beforeId !== id) this.setPosition(id, column, to, beforeId)
      return result.ok ? { ok: true, card: this.mustGetCard(id) } : result
    })
  }

  markDone(id: string, by: ChangeBy): ChangeResult {
    return this.moveCard(id, 'done', null, by)
  }

  addLinks(id: string, keys: string[], by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      this.insertLinks(id, keys)
    })
  }

  /**
   * Puts stretches of time on a card. Unlike links, it sets no lock: time I
   * placed is a correction the rules and the AI may still improve on.
   */
  moveSpansTo(id: string, spanIds: string[], by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      const kept = this.sql('UPDATE spans SET kept_off = 0 WHERE id = ?')
      for (const spanId of spanIds) {
        this.updateSpan(spanId, { cardId: id })
        kept.run(spanId)
      }
    })
  }

  /** Takes stretches of time off a card, for good: see `isKeptOff`. */
  takeSpansOff(id: string, spanIds: string[], by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      const off = this.sql(
        'UPDATE spans SET card_id = NULL, kept_off = 1 WHERE id = ? AND card_id = ?'
      )
      for (const spanId of spanIds) off.run(spanId, id)
    })
  }

  removeLinks(id: string, keys: string[], by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      const remove = this.sql('DELETE FROM card_links WHERE card_id = ? AND key = ?')
      for (const key of keys) remove.run(id, key)
    })
  }

  /** A new ask is mine after all: it becomes a normal card. */
  keepAsk(id: string, by: ChangeBy): ChangeResult {
    return this.change(id, by, null, () => {
      this.sql('UPDATE cards SET is_ask = 0 WHERE id = ?').run(id)
    })
  }

  /**
   * Takes a card off the board. Only I can dismiss a card that is not an ask,
   * or a fact (a goal I removed from my journal).
   */
  dismissCard(id: string, by: ChangeBy): ChangeResult {
    const row = this.cardRow(id)
    if (row && !passesLocks(by) && !by.fact && !row.is_ask) {
      return { ok: false, refused: 'not-an-ask' }
    }
    return this.change(id, by, null, () => {
      this.sql('UPDATE cards SET dismissed_at = ? WHERE id = ?').run(this.now(), id)
    })
  }

  /**
   * Moves `from`'s links, spans and trail to `into`, and removes `from`.
   * `into` keeps its title and place.
   */
  mergeCards(fromId: string, intoId: string, by: ChangeBy): ChangeResult {
    return this.transaction((): ChangeResult => {
      const from = this.cardRow(fromId)
      const into = this.cardRow(intoId)
      if (!from || !into || from.dismissed_at !== null || fromId === intoId) {
        return { ok: false, refused: 'missing' }
      }
      this.insertLinks(intoId, this.linksOf(fromId))
      if (into.label === null && from.label !== null) {
        this.db
          .prepare('UPDATE cards SET label = ?, lock_label = ? WHERE id = ?')
          .run(from.label, from.lock_label, intoId)
      }
      if (into.topic_id === null && from.topic_id !== null) {
        this.db
          .prepare('UPDATE cards SET topic_id = ?, lock_topic = ? WHERE id = ?')
          .run(from.topic_id, from.lock_topic, intoId)
      }
      this.sql('UPDATE spans SET card_id = ? WHERE card_id = ?').run(intoId, fromId)
      this.sql('UPDATE trail SET card_id = ? WHERE card_id = ?').run(intoId, fromId)
      this.sql('DELETE FROM cards WHERE id = ?').run(fromId)
      this.noteMerge(fromId, intoId)
      return this.touch(intoId, by)
    })
  }

  /** Remembers where a merged card went, so what pointed at it (a journal goal) can follow. */
  private noteMerge(fromId: string, intoId: string): void {
    const now = this.now()
    const merges = this.getMeta(MERGED_KEY, MergedCards) ?? {}
    for (const [id, entry] of Object.entries(merges)) {
      if (entry.at < now - MERGED_KEEP_MS) delete merges[id]
    }
    merges[fromId] = { into: intoId, at: now }
    this.setMeta(MERGED_KEY, merges)
  }

  // ---------- Trail ----------

  appendTrail(entry: TrailEntry): void {
    this.db
      .prepare('INSERT INTO trail (card_id, ts, actor, text, event_ids) VALUES (?, ?, ?, ?, ?)')
      .run(entry.cardId, entry.ts, entry.actor, entry.text, JSON.stringify(entry.eventIds))
  }

  trailCount(cardId: string): number {
    const row = this.sql('SELECT COUNT(*) AS n FROM trail WHERE card_id = ?').get(cardId) as {
      n: number
    }
    return Number(row.n)
  }

  /** Oldest first. */
  trailFor(cardIds: string[]): TrailEntry[] {
    if (cardIds.length === 0) return []
    const marks = cardIds.map(() => '?').join(', ')
    const rows = this.db
      .prepare(`SELECT * FROM trail WHERE card_id IN (${marks}) ORDER BY ts, seq`)
      .all(...cardIds) as unknown as TrailRow[]
    return rows.map((row) => ({
      cardId: row.card_id,
      ts: row.ts,
      actor: row.actor,
      text: row.text,
      eventIds: JSON.parse(row.event_ids) as string[]
    }))
  }

  /**
   * The newest `limit` trail entries after `afterSeq`, oldest first, with
   * their card's title and their place in the trail (for the next call).
   */
  trailAfter(afterSeq: number, limit: number): { seq: number; entry: InspectTrailEntry }[] {
    const rows = this.db
      .prepare(
        `SELECT trail.*, cards.title AS card_title, cards.label AS card_label FROM trail
         LEFT JOIN cards ON cards.id = trail.card_id
         WHERE trail.seq > ? ORDER BY trail.seq DESC LIMIT ?`
      )
      .all(afterSeq, limit) as unknown as (TrailRow & {
      seq: number
      card_title: string | null
      card_label: string | null
    })[]
    return rows.reverse().map((row) => ({
      seq: row.seq,
      entry: {
        cardId: row.card_id,
        cardTitle: row.card_title ?? '(card removed)',
        cardLabel: CardLabel.safeParse(row.card_label).data ?? null,
        ts: row.ts,
        actor: row.actor,
        text: row.text,
        eventIds: JSON.parse(row.event_ids) as string[]
      }
    }))
  }

  // ---------- Decisions ----------

  /** Logs what I or Claude did to a card, so a replay of the day can do it again. */
  recordDecision(input: DecisionInput): void {
    const decision = Decision.parse(input)
    this.db
      .prepare(
        'INSERT INTO decisions (ts, actor, op, card_id, links, reason, asked, change) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        decision.ts,
        decision.actor,
        decision.change.op,
        decision.cardId,
        JSON.stringify(decision.links),
        decision.reason,
        decision.asked ? 1 : 0,
        JSON.stringify(decision.change)
      )
  }

  /** Decisions made within `[start, end)`, oldest first. Broken rows are left out. */
  decisionsBetween(start: number, end: number): Decision[] {
    const rows = this.db
      .prepare('SELECT * FROM decisions WHERE ts >= ? AND ts < ? ORDER BY ts, seq')
      .all(start, end) as unknown as DecisionRow[]
    return rows.flatMap((row) => {
      const parsed = Decision.safeParse({
        ts: row.ts,
        actor: row.actor,
        cardId: row.card_id,
        links: safeJson(row.links),
        reason: row.reason,
        asked: row.asked === 1,
        change: safeJson(row.change)
      })
      return parsed.success ? [parsed.data] : []
    })
  }

  /** Whether any decision was logged at all, e.g. so a one-off fill runs only once. */
  hasDecisions(): boolean {
    return this.sql('SELECT 1 FROM decisions LIMIT 1').get() !== undefined
  }

  /** When the first decision was logged, or null when none was. */
  firstDecisionTime(): number | null {
    const row = this.sql('SELECT MIN(ts) AS ts FROM decisions').get() as { ts: number | null }
    return row.ts ?? null
  }

  /** One actor's trail entries before `before`, oldest first. */
  trailBy(actor: Actor, before: number): TrailEntry[] {
    const rows = this.sql('SELECT * FROM trail WHERE actor = ? AND ts < ? ORDER BY ts, seq').all(
      actor,
      before
    ) as unknown as TrailRow[]
    return rows.map((row) => ({
      cardId: row.card_id,
      ts: row.ts,
      actor: row.actor,
      text: row.text,
      eventIds: JSON.parse(row.event_ids) as string[]
    }))
  }

  /**
   * Gives a card another id, with its links, spans and trail. A replay uses it
   * when a card the rules made now is the one a logged decision was about.
   */
  renameCardId(fromId: string, toId: string): boolean {
    return this.transaction(() => {
      if (!this.cardRow(fromId) || this.cardRow(toId)) return false
      this.db.exec('PRAGMA defer_foreign_keys = ON')
      this.sql('UPDATE cards SET id = ? WHERE id = ?').run(toId, fromId)
      for (const table of ['card_links', 'spans', 'trail']) {
        this.sql(`UPDATE ${table} SET card_id = ? WHERE card_id = ?`).run(toId, fromId)
      }
      return true
    })
  }

  // ---------- Day snapshots ----------

  /** Saves the day's board, over any saved before for that day. Kept forever. */
  saveDayRecord(record: DayRecord): void {
    const data = gzipSync(JSON.stringify(record))
    this.db
      .prepare(
        `INSERT INTO day_snapshots (day, at, data) VALUES (?, ?, ?)
         ON CONFLICT (day) DO UPDATE SET at = excluded.at, data = excluded.data`
      )
      .run(record.date, record.at, data)
  }

  /** The board saved for a day, or null when none was (or it can't be read). */
  dayRecord(day: string): DayRecord | null {
    const row = this.sql('SELECT data FROM day_snapshots WHERE day = ?').get(day) as
      { data: Uint8Array } | undefined
    if (!row) return null
    try {
      const parsed = DayRecord.safeParse(JSON.parse(gunzipSync(row.data).toString('utf8')))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  /** The days that have a saved board, oldest first. */
  recordedDays(): string[] {
    const rows = this.sql('SELECT day FROM day_snapshots ORDER BY day').all() as {
      day: string
    }[]
    return rows.map((row) => row.day)
  }

  // ---------- Settings and small state ----------

  /** The saved settings, with defaults for anything missing or broken. */
  settings(): BoardSettings {
    const saved = this.getValue('settings')
    const parsed = BoardSettings.safeParse(saved ?? {})
    return parsed.success ? parsed.data : DEFAULT_BOARD_SETTINGS
  }

  /** Saves the changed fields. Throws on bad values or unknown keys, without saving. */
  updateSettings(patch: BoardSettingsPatch): BoardSettings {
    const next = BoardSettings.parse({ ...this.settings(), ...BoardSettingsPatch.parse(patch) })
    this.setValue('settings', next)
    return next
  }

  /** A small JSON value by name, checked with `schema`; null when missing or not valid. */
  getMeta<S extends z.ZodType>(key: string, schema: S): z.infer<S> | null {
    const parsed = schema.safeParse(this.getValue(`meta:${key}`))
    return parsed.success ? parsed.data : null
  }

  setMeta(key: string, value: unknown): void {
    this.setValue(`meta:${key}`, value)
  }

  // ---------- Upkeep ----------

  /** Deletes events, decisions and Claude runs older than their retention. Returns how many events went. */
  cleanup(): number {
    const cutoff = this.now() - EVENT_RETENTION_DAYS * DAY_MS
    const result = this.sql('DELETE FROM events WHERE ts < ?').run(cutoff)
    this.sql('DELETE FROM decisions WHERE ts < ?').run(cutoff)
    this.db
      .prepare('DELETE FROM claude_runs WHERE at < ?')
      .run(this.now() - CLAUDE_RUN_RETENTION_DAYS * DAY_MS)
    return Number(result.changes)
  }

  // ---------- Claude use ----------

  recordClaudeRun(record: ClaudeRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO claude_runs (at, kind, model, duration_ms, input_tokens, output_tokens,
           cache_read_tokens, cache_write_tokens, cost_usd, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.at,
        record.kind,
        record.model,
        record.durationMs,
        record.inputTokens,
        record.outputTokens,
        record.cacheReadTokens,
        record.cacheWriteTokens,
        record.costUsd,
        record.status
      )
  }

  /** Runs that started within `[start, end)`, newest first. */
  claudeRuns(start: number, end: number): ClaudeRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM claude_runs WHERE at >= ? AND at < ? ORDER BY at DESC, seq DESC')
      .all(start, end) as unknown as ClaudeRunRow[]
    return rows.map((row) => ({
      at: row.at,
      kind: row.kind,
      model: row.model,
      durationMs: row.duration_ms,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
      costUsd: row.cost_usd,
      status: CLAUDE_RUN_STATUSES.includes(row.status as ClaudeRunStatus)
        ? (row.status as ClaudeRunStatus)
        : 'failed'
    }))
  }

  /** When the oldest Claude run still kept started; null when none is. */
  firstClaudeRunAt(): number | null {
    const row = this.db.prepare('SELECT MIN(at) AS at FROM claude_runs').get() as
      { at: number | null } | undefined
    return row?.at ?? null
  }

  /** Use per local day and kind from day `from` to day `to`, oldest day first. */
  claudeUse(from: string, to: string): ClaudeUseTotal[] {
    const totals = new Map<string, ClaudeUseTotal>()
    const runs = this.claudeRuns(dayRange(from).start, dayRange(to).end).reverse()
    for (const run of runs) {
      const day = boardDay(run.at)
      const id = `${day}\n${run.kind}`
      const total = totals.get(id) ?? {
        day,
        kind: run.kind,
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0
      }
      total.runs++
      total.inputTokens += run.inputTokens
      total.outputTokens += run.outputTokens
      total.cacheReadTokens += run.cacheReadTokens
      total.cacheWriteTokens += run.cacheWriteTokens
      total.costUsd += run.costUsd ?? 0
      totals.set(id, total)
    }
    return [...totals.values()]
  }

  // ---------- Inside ----------

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (!statement) {
      // Queries with a list of ids make a new text per length; don't keep them all.
      if (this.statements.size >= 300) this.statements.clear()
      statement = this.db.prepare(text)
      this.statements.set(text, statement)
    }
    return statement
  }

  private newCardId(actor: Actor, now: number): string {
    if (actor === 'you' || actor === 'claude') return randomUUID()
    const anchor = this.idAnchor ?? `at:${now}`
    for (;;) {
      const id = `r-${createHash('sha256').update(`${anchor}#${this.idCount++}`).digest('hex').slice(0, 24)}`
      if (!this.cardRow(id)) return id
    }
  }

  private getValue(key: string): unknown {
    const row = this.sql('SELECT value FROM kv WHERE key = ?').get(key) as
      { value: string } | undefined
    if (!row) return undefined
    try {
      return JSON.parse(row.value)
    } catch {
      return undefined
    }
  }

  private setValue(key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
      )
      .run(key, JSON.stringify(value))
  }

  /**
   * Applies `work` unless `field` is locked and the change is not mine.
   * Then marks the card updated and writes the trail entry.
   */
  private change(
    id: string,
    by: ChangeBy,
    field: keyof CardLocks | null,
    work: () => void
  ): ChangeResult {
    return this.transaction((): ChangeResult => {
      const row = this.cardRow(id)
      if (!row || row.dismissed_at !== null) return { ok: false, refused: 'missing' }
      const locked = field === 'place' ? this.placeLocked(row) : field && row[LOCK_COLUMNS[field]]
      if (field && !passesLocks(by) && locked) {
        return { ok: false, refused: 'locked' }
      }
      work()
      return this.touch(id, by)
    })
  }

  /** When I put the card where it is now, or null when someone else moved it since. */
  placedByMe(id: string): number | null {
    return this.cardRow(id)?.placed_at ?? null
  }

  /**
   * Where I put a card holds for what was known then, and for a while. An
   * event about the card or time on it after that is news my move didn't
   * weigh, so rules and Claude may move it again.
   */
  private placeLocked(row: CardRow): boolean {
    if (row.lock_place !== 1) return false
    const since = row.placed_at ?? 0
    if (this.now() - since >= PLACE_HOLD_MS) return false
    const news = this.db
      .prepare(
        `SELECT 1 FROM card_links l JOIN event_keys k ON k.key = l.key JOIN events e ON e.id = k.event_id
         WHERE l.card_id = ? AND e.ts > ?
         UNION ALL SELECT 1 FROM spans WHERE card_id = ? AND start_at > ?
         LIMIT 1`
      )
      .get(row.id, since, row.id, since)
    return news === undefined
  }

  private setPosition(
    id: string,
    column: Column,
    lane: Lane | null,
    beforeId: string | null
  ): void {
    const others = this.db
      .prepare(
        `SELECT id, COALESCE(sort_at, created_at) AS key FROM cards
         WHERE dismissed_at IS NULL AND col = ? AND lane IS ? AND id != ?
         ORDER BY key, rowid`
      )
      .all(column, lane, id) as { id: string; key: number }[]
    const found = beforeId === null ? -1 : others.findIndex((each) => each.id === beforeId)
    const index = found === -1 ? others.length : found
    const previous = others[index - 1]?.key
    const next = others[index]?.key
    const setKey = this.sql('UPDATE cards SET sort_at = ? WHERE id = ?')
    if (previous === undefined && next === undefined) return
    if (next === undefined || previous === undefined || next - previous >= 2) {
      const key =
        next === undefined
          ? (previous ?? 0) + 1
          : previous === undefined
            ? next - 1
            : Math.floor((previous + next) / 2)
      setKey.run(key, id)
      return
    }
    // No room between the two: push the cards from here down just enough to make some.
    let key = previous
    for (const each of [{ id, key: previous + 1 }, ...others.slice(index)]) {
      key = Math.max(each.key, key + 1)
      if (each.id === id || key !== each.key) setKey.run(key, each.id)
    }
  }

  private touch(id: string, by: ChangeBy): ChangeResult {
    const now = this.now()
    this.sql('UPDATE cards SET updated_at = ? WHERE id = ?').run(now, id)
    this.appendTrail({
      cardId: id,
      ts: now,
      actor: by.actor,
      text: by.reason,
      eventIds: by.eventIds ?? []
    })
    return { ok: true, card: this.mustGetCard(id) }
  }

  private insertLinks(id: string, keys: string[]): void {
    const insert = this.sql('INSERT OR IGNORE INTO card_links (card_id, key) VALUES (?, ?)')
    for (const key of keys) if (key) insert.run(id, key)
  }

  private linksOf(id: string): string[] {
    const rows = this.db
      .prepare('SELECT key FROM card_links WHERE card_id = ? ORDER BY rowid')
      .all(id) as unknown as { key: string }[]
    return rows.map((row) => row.key)
  }

  private cardRow(id: string): CardRow | undefined {
    return this.sql('SELECT * FROM cards WHERE id = ?').get(id) as unknown as CardRow | undefined
  }

  private mustGetRow(id: string): CardRow {
    const row = this.cardRow(id)
    if (!row) throw new Error(`No card ${id}`)
    return row
  }

  private mustGetCard(id: string): Card {
    return this.cardFromRow(this.mustGetRow(id), this.dayStart())
  }

  private dayStart(day?: string): number {
    if (day) return dayRange(day).start
    const today = new Date(this.now())
    return new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  }

  /** Many cards at once, with their links read in one query. */
  private cardsFromRows(rows: CardRow[], dayStart: number): Card[] {
    if (rows.length === 0) return []
    const found = this.sql(
      'SELECT card_id, key FROM card_links WHERE card_id IN (SELECT value FROM json_each(?)) ORDER BY rowid'
    ).all(JSON.stringify(rows.map((row) => row.id))) as unknown as {
      card_id: string
      key: string
    }[]
    const links = new Map<string, string[]>()
    for (const link of found) {
      const list = links.get(link.card_id)
      if (list) list.push(link.key)
      else links.set(link.card_id, [link.key])
    }
    return rows.map((row) => this.cardFromRow(row, dayStart, links.get(row.id) ?? []))
  }

  private cardFromRow(row: CardRow, dayStart: number, links?: string[]): Card {
    return {
      id: row.id,
      title: row.title,
      column: row.col,
      lane: row.lane,
      colour: row.colour,
      links: links ?? this.linksOf(row.id),
      label: CardLabel.safeParse(row.label).data ?? null,
      isAsk: row.is_ask === 1,
      fromYesterday: row.col !== 'done' && row.created_at < dayStart,
      createdAt: row.created_at,
      doneAt: row.done_at,
      locks: {
        place: this.placeLocked(row),
        title: row.lock_title === 1,
        label: row.lock_label === 1,
        topic: row.lock_topic === 1
      },
      ongoing: row.ongoing === 1,
      topicId: row.topic_id
    }
  }
}

/** How long a place I chose holds when nothing new comes in about the card. */
export const PLACE_HOLD_MS = 2 * 60 * 60_000

const LOCK_COLUMNS = {
  place: 'lock_place',
  title: 'lock_title',
  label: 'lock_label',
  topic: 'lock_topic'
} as const satisfies Record<keyof CardLocks, keyof CardRow>

function laneFor(column: Column, lane: Lane | null): Lane | null {
  if (column !== 'in_progress') return null
  return lane ?? 'waiting_me'
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function eventFromRow(row: EventRow): BoardEvent {
  return {
    id: row.id,
    source: row.source as BoardEvent['source'],
    kind: row.kind,
    ts: row.ts,
    payload: JSON.parse(row.payload) as unknown,
    keys: JSON.parse(row.keys) as string[]
  }
}

function topicFromRow(row: TopicRow): Topic {
  return {
    id: row.id,
    name: row.name,
    colour: row.colour,
    createdAt: row.created_at,
    closedAt: row.closed_at,
    locks: { name: row.lock_name === 1, closed: row.lock_closed === 1 }
  }
}

function spanFromRow(row: SpanRow): Span {
  return {
    id: row.id,
    start: row.start_at,
    end: row.end_at,
    kind: row.kind,
    context: row.context ? Context.parse(JSON.parse(row.context)) : null,
    label: row.label,
    cardId: row.card_id
  }
}
