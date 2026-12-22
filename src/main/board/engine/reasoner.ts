import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  BoardChanges,
  CalendarAgenda,
  CARD_LABELS,
  ClaudeSession,
  GithubPr,
  JiraIssue,
  LABEL_MEANINGS,
  LABEL_NAMES,
  SlackMessage,
  boardDay,
  dayRange,
  linkKeysIn,
  placeName,
  type AskProposal,
  type AskResult,
  type BoardChange,
  type BoardEvent,
  type BoardSettings,
  type Card,
  type ClaudeRunStatus,
  type Span,
  type Column,
  type DecisionChange,
  type HerdrPlaceAnswer,
  type Lane,
  type ReasonerRun
} from '@shared/board'
import { guardSettings, startClaudeRun, type ClaudeRun } from '../../claude'
import { countsAsMeeting, meetingKeyOf } from '../agenda'
import { keysForCard } from './meetings'
import type { Placer } from './placer'
import { PollSkipped, recordDetail, runRecord, type PollHost } from '../collectors/poller'
import { isIgnored } from '../ignore'
import { REASONER_RUN_KEY } from '../snapshot'
import type { BoardStore, ChangeBy, ChangeRefusal } from '../store'
import type { Clock, Logger } from '../types'
import { askThread, iWroteAfter } from './asks'
import { keyName, type Cards } from './cards'
import { payloadOf, type Observation } from './context'
import { Goals } from './goals'
import { isIdentityKey } from './links'
import { applyTopicChange, goalCardToTopic } from '../history/topics'
import {
  activityLines,
  currentShown,
  displayKey,
  privateRepos,
  timelineEntries
} from './reasonerContext'
import { clockTime, duration, folderName, shorten } from './text'

export const REASONER_MODEL = 'sonnet'
export const REASONER_MAX_RUNS_PER_HOUR = 20
/** A span of mine with no card this long is worth asking about. */
export const UNLINKED_SPAN_MS = 5 * 60_000
/** How long to wait for the app to connect the polls' host (Claude's path and the guard). */
const NOT_CONNECTED_RETRY_MS = 60_000
const HOUR_MS = 60 * 60_000
const RUN_TIMEOUT_MS = 3 * 60_000
/** Events kept for the next run; the prompt shows a compact, capped form of them. */
const MAX_INBOX = 5000
/** The whole board: every open card, then done and dismissed ones, newest first, up to this many. */
const MAX_CARDS = 300
const MAX_SESSIONS = 8
/** Today's calendar events shown; past ones drop first. */
export const MAX_AGENDA = 20
/** Messages of an open ask's thread shown with it. */
const ASK_THREAD_MESSAGES = 20
/**
 * Other cards' latest linked messages: a message seen in an earlier run (like
 * "1.7.3 is released") is otherwise gone by the time the card should close.
 */
const CARD_MESSAGES = 3
/** Closed topics stay in the prompt this long, so Claude doesn't make them again. */
const CLOSED_TOPIC_DAYS = 7

/** The `getMeta` key for the start times of recent runs, so the hourly cap holds across a restart. */
export const REASONER_STATE_KEY = 'reasonerState'
const ReasonerState = z.object({
  recent: z.array(z.number()),
  /** The event log up to here was handed to a run; what is after it waits for the next. */
  readTo: z.number().optional(),
  dueAt: z.number().nullable().optional()
})

export interface ReasonerOptions {
  /**
   * Shared with the polled inputs: Claude's path and the guard, the usage
   * limit, and the one slot, so the reasoner and the polls never run at once.
   */
  polls: PollHost
  /** Unset: `sonnet`. */
  model?: string
  /** Unset: 3 min. */
  timeoutMs?: number
}

export interface ReasonerDeps {
  store: BoardStore
  cards: Cards
  clock: Clock
  log: Logger
  settings(): BoardSettings
  /** Never runs while I'm away or tracking is paused. */
  active(): boolean
  changed(): void
  /** What I'm on now, for its keys. */
  observation?: () => Observation | null
  /** Claude put this card in Focused: the one there before leaves, as when I move one there. */
  focused?: (cardId: string) => void
  /** Background runs also pick where a new Claude session for a card would go. */
  placer?: Placer
  options: ReasonerOptions
}

/** What one run was given, so its answer can be mapped back to real ids. */
interface RunInput {
  prompt: string
  /** `c1` → card id. */
  cards: Map<string, string>
  /** `t1` → topic id. */
  topics: Map<string, string>
  /** `s1` → the span ids of that timeline entry. */
  spans: Map<string, string[]>
  /** The only keys it may add: the ones in the events it saw. */
  keys: Set<string>
  events: BoardEvent[]
}

/**
 * Claude for the unclear parts: which Slack messages are asks, which threads
 * wait on others, names for cards made from a branch or tab, and which card
 * an unlinked stretch of time belongs to. One `claude -p` run at a time, with
 * no tools; its answer is checked with zod and applied through the store as
 * `claude`, so my locks win.
 */
export class Reasoner {
  private inbox: BoardEvent[] = []
  /** While a plan I asked for is applied: its changes get past my locks. */
  private asking = false
  /** Why the store refused the last change, for a plan that stops there. */
  private refused: ChangeRefusal | null = null
  private readonly proposals = new Map<
    string,
    { input: RunInput; changes: BoardChange[]; steps: string[] }
  >()
  private dueAt: number | null = null
  private running: ClaudeRun | null = null
  private busy = false
  private timer: unknown
  private stopped = false
  private recent: number[]
  /** Until then, a request runs as soon as the limits allow (I asked for fresh data). */
  private hurryUntil = 0

  private readTo: number

  constructor(private readonly deps: ReasonerDeps) {
    const state = deps.store.getMeta(REASONER_STATE_KEY, ReasonerState)
    this.recent = state?.recent ?? []
    this.dueAt = state?.dueAt ?? null
    this.readTo = state?.readTo ?? deps.store.lastEventRow()
  }

  /**
   * After a restart: what was stored since the last run is still Claude's to see, and a
   * run that was due still runs. `keep` cleans keys the way new events are cleaned.
   */
  resume(keep: (keys: string[]) => string[]): void {
    const waiting = this.deps.store.eventsAfterRow(this.readTo, MAX_INBOX)
    this.inbox = [...waiting.map((event) => ({ ...event, keys: keep(event.keys) })), ...this.inbox]
    if (this.inbox.length > MAX_INBOX) this.inbox.splice(0, this.inbox.length - MAX_INBOX)
    this.schedule()
  }

  /** Keeps every event for the next run: Claude sees all the Board knows. */
  collect(event: BoardEvent): void {
    this.inbox.push(event)
    if (this.inbox.length > MAX_INBOX) this.inbox.splice(0, this.inbox.length - MAX_INBOX)
  }

  /** Run at `at`, or as soon after as the limits allow. An earlier request wins. */
  request(at: number): void {
    if (this.stopped) return
    const now = this.deps.clock.now()
    if (now < this.hurryUntil) at = Math.min(at, now)
    const due = this.dueAt === null ? at : Math.min(this.dueAt, at)
    if (due !== this.dueAt) {
      this.dueAt = due
      this.saveState()
    }
    // Rules ask mid-batch: wait until the batch is done, so the run sees all of its events.
    queueMicrotask(() => this.schedule())
  }

  /** Until `untilMs`, requests (and the one waiting now) run as soon as the limits allow. */
  hurry(untilMs: number): void {
    if (this.stopped) return
    this.hurryUntil = Math.max(this.hurryUntil, untilMs)
    if (this.dueAt !== null) this.dueAt = Math.min(this.dueAt, this.deps.clock.now())
    this.schedule()
  }

  /** Call when I come back or resume, so a waiting run can start. */
  poke(): void {
    this.schedule()
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== undefined) this.deps.clock.clearTimeout(this.timer)
    this.timer = undefined
    this.running?.cancel()
  }

  private schedule(): void {
    const { clock } = this.deps
    if (this.timer !== undefined) clock.clearTimeout(this.timer)
    this.timer = undefined
    if (this.dueAt === null || this.busy || this.stopped || !this.deps.active()) return
    const now = clock.now()
    this.recent = this.recent.filter((at) => at > now - HOUR_MS)
    const capFreeAt =
      this.recent.length < REASONER_MAX_RUNS_PER_HOUR
        ? 0
        : (this.recent[this.recent.length - REASONER_MAX_RUNS_PER_HOUR] ?? 0) + HOUR_MS
    const { polls } = this.deps.options
    const notReady = polls.connected() ? 0 : now + NOT_CONNECTED_RETRY_MS
    const at = Math.max(this.dueAt, polls.slot.limitedUntil() ?? 0, capFreeAt, notReady)
    if (at > now) {
      this.timer = clock.setTimeout(() => {
        this.timer = undefined
        this.schedule()
      }, at - now)
      return
    }
    this.dueAt = null
    void this.run(now)
  }

  private async run(now: number): Promise<void> {
    this.busy = true
    this.recent.push(now)
    const readBefore = this.readTo
    this.readTo = this.deps.store.lastEventRow()
    this.saveState()
    const events = this.inbox
    this.inbox = []
    let record: ReasonerRun | null
    try {
      record = await this.deps.options.polls.slot.run(() => this.reason(events))
    } catch (error) {
      if (error instanceof PollSkipped) {
        // The usage limit is hit: try again once it resets, with the same events.
        this.recent.pop()
        this.saveState()
        record = null
      } else {
        this.deps.log.error('The reasoner failed', error)
        record = { at: now, ok: false, proposed: 0, applied: 0, message: errorText(error) }
      }
    }
    this.running = null
    this.busy = false
    if (this.stopped) return
    if (!record) {
      this.inbox = [...events, ...this.inbox]
      this.readTo = readBefore
      this.dueAt ??= this.deps.clock.now()
      this.saveState()
      this.schedule()
      return
    }
    try {
      this.deps.store.setMeta(REASONER_RUN_KEY, record)
    } catch (error) {
      this.deps.log.error('Could not save the reasoner run', error)
    }
    this.deps.changed()
    this.schedule()
  }

  private async reason(events: BoardEvent[]): Promise<ReasonerRun> {
    const { store, options, clock, log } = this.deps
    const now = clock.now()
    const host = options.polls.connected()
    if (!host) throw new Error('The app has not connected the AI yet')
    const claude = await host.environment()
    if (this.stopped) return { at: now, ok: false, proposed: 0, applied: 0, message: 'Stopped' }
    const input = buildInput(
      store,
      this.deps.settings(),
      events,
      now,
      this.deps.observation?.() ?? null
    )
    const placing = this.deps.placer?.request(input.cards)
    const prompt = placing ? `${input.prompt}\n${placing}` : input.prompt
    log.info(`Reasoner prompt: ${prompt.length} chars, about ${promptTokens(prompt)} tokens`)
    const { outcome, report } = await this.runClaude(prompt, 'reasoner', claude, host.guard)
    if (this.stopped) {
      report('skipped')
      return { at: now, ok: false, proposed: 0, applied: 0, message: 'Stopped' }
    }

    if (outcome.status === 'usage-limit') {
      report('skipped')
      options.polls.slot.limitHit(outcome.usageLimit?.resetsAt?.getTime())
      this.inbox = [...events, ...this.inbox]
      this.dueAt ??= clock.now()
      return { at: now, ok: false, proposed: 0, applied: 0, message: 'Usage limit reached' }
    }
    if (outcome.status !== 'success') {
      log.warn(`The reasoner run failed (${report('failed')})`)
      return {
        at: now,
        ok: false,
        proposed: 0,
        applied: 0,
        message: outcome.error ?? outcome.status
      }
    }
    const parsed = parseChanges(outcome.text ?? '')
    if (!parsed.ok) {
      log.warn(`Dropped the reasoner's answer: ${parsed.error} (${report('failed')})`)
      return {
        at: now,
        ok: false,
        proposed: 0,
        applied: 0,
        message: `Its answer was not valid: ${parsed.error}`
      }
    }
    this.deps.placer?.accept(parsed.places, input.cards)
    const applied = store.transaction(() => this.apply(parsed.changes, input))
    log.info(`Applied ${applied} of ${parsed.changes.length} changes (${report('ok')})`)
    return {
      at: now,
      ok: true,
      proposed: parsed.changes.length,
      applied,
      message:
        parsed.changes.length === 0
          ? 'Nothing to change'
          : `Applied ${applied} of ${parsed.changes.length} changes`
    }
  }

  /** One run with no tools, cancelled after the timeout; `report` stores it under `kind`. */
  private async runClaude(
    prompt: string,
    kind: string,
    claude: { binary: string; env: NodeJS.ProcessEnv },
    guard: Parameters<typeof guardSettings>[0],
    model: string = this.deps.options.model ?? REASONER_MODEL
  ): Promise<{
    outcome: Awaited<ClaudeRun['done']>
    report: (status: ClaudeRunStatus) => string
  }> {
    const { store, options, clock } = this.deps
    const cwd = join(store.dataDir, 'reasoner')
    mkdirSync(cwd, { recursive: true })
    const run = startClaudeRun({
      prompt,
      cwd,
      binary: claude.binary,
      env: claude.env,
      model,
      permissionMode: 'dontAsk',
      tools: [],
      strictMcpConfig: true,
      noSessionPersistence: true,
      settings: guardSettings(guard, [])
    })
    if (kind === 'reasoner') this.running = run
    const startedAt = clock.now()
    const timeout = clock.setTimeout(() => run.cancel(), options.timeoutMs ?? RUN_TIMEOUT_MS)
    const outcome = await run.done
    clock.clearTimeout(timeout)
    const report = (status: ClaudeRunStatus): string => {
      const record = runRecord(kind, model, startedAt, outcome, status)
      options.polls.recordRun(record)
      return recordDetail(record)
    }
    return { outcome, report }
  }

  /** A small run of its own (e.g. picking a herdr spot), on another model; the answer's text. */
  async quick(prompt: string, kind: string, model: string): Promise<string> {
    const { options, log } = this.deps
    const host = options.polls.connected()
    if (!host) throw new Error('The app has not connected the AI yet')
    const claude = await host.environment()
    const { outcome, report } = await this.runClaude(prompt, kind, claude, host.guard, model)
    if (outcome.status === 'usage-limit') {
      report('skipped')
      options.polls.slot.limitHit(outcome.usageLimit?.resetsAt?.getTime())
      throw new Error('The AI hit its usage limit. Try again later.')
    }
    if (outcome.status !== 'success') {
      log.warn(`A ${kind} run failed (${report('failed')})`)
      throw new Error(`The AI could not answer: ${outcome.error ?? outcome.status}`)
    }
    report('ok')
    return outcome.text ?? ''
  }

  /**
   * What I asked for in my own words, as a plan I see before anything
   * changes. The same view of the board as a background run, without its
   * upkeep: only what I asked.
   */
  async ask(request: { cardId: string | null; text: string }): Promise<AskProposal> {
    const { store, options, clock, log } = this.deps
    const host = options.polls.connected()
    if (!host) throw new Error('The app has not connected the AI yet')
    const claude = await host.environment()
    const now = clock.now()
    const named = linkKeysIn(request.text)
    const input = buildInput(
      store,
      this.deps.settings(),
      askEvents(store, now, named),
      now,
      this.deps.observation?.() ?? null
    )
    // I named these links myself, so a card may have them even if no input reported them.
    for (const key of named) input.keys.add(key)
    const ref = request.cardId
      ? ([...input.cards].find(([, id]) => id === request.cardId)?.[0] ?? null)
      : null
    if (request.cardId && !ref) throw new Error('That card is not on the board any more')
    const prompt = `${input.prompt}\n${askSection(request.text, ref, named.length > 0)}`
    const { outcome, report } = await this.runClaude(prompt, 'ask', claude, host.guard)
    if (outcome.status === 'usage-limit') {
      report('skipped')
      options.polls.slot.limitHit(outcome.usageLimit?.resetsAt?.getTime())
      throw new Error('The AI hit its usage limit. Try again later.')
    }
    if (outcome.status !== 'success') {
      log.warn(`An ask run failed (${report('failed')})`)
      throw new Error(`The AI could not answer: ${outcome.error ?? outcome.status}`)
    }
    const parsed = parseAnswer(outcome.text ?? '')
    if (!parsed.ok) {
      log.warn(`Dropped the answer to an ask: ${parsed.error} (${report('failed')})`)
      throw new Error(`The AI's answer was not valid: ${parsed.error}`)
    }
    report('ok')
    const changes = parsed.changes.map((change) => ({
      ...change,
      reason: `${change.reason} (you asked)`
    }))
    const id = randomUUID()
    const steps = changes.map((change) => stepText(change, input, changes, store))
    this.proposals.set(id, { input, changes, steps })
    // Only the latest few plans can still be applied.
    for (const old of [...this.proposals.keys()].slice(0, -MAX_PROPOSALS)) {
      this.proposals.delete(old)
    }
    return { id, steps, note: parsed.message ?? null }
  }

  /** All of the plan, or none of it: a request half done is not what I asked for. */
  applyAsk(id: string): AskResult {
    const proposal = this.proposals.get(id)
    if (!proposal) return { ok: false, failed: 'This plan is gone. Ask again.' }
    this.proposals.delete(id)
    const { changes, steps, input } = proposal
    const indexes = [...changes.keys()]
    const order = [
      ...indexes.filter((index) => changes[index].op === 'unlink'),
      ...indexes.filter((index) => changes[index].op !== 'unlink')
    ]
    this.asking = true
    try {
      this.deps.store.transaction(() =>
        this.deps.cards.holdingMerges(() => {
          for (const index of order) {
            this.refused = null
            if (!this.applyOne(changes[index], input)) {
              throw new StepRefused(`${steps[index]}: ${refusalText(this.refused)}`)
            }
          }
        })
      )
    } catch (error) {
      if (error instanceof StepRefused) return { ok: false, failed: error.step }
      throw error
    } finally {
      this.asking = false
    }
    this.deps.changed()
    return { ok: true, applied: changes.length }
  }

  /**
   * Link removals go first, so a key moving to another card is free before
   * the card that takes it is made. Merges of shared keys wait for the whole
   * list.
   */
  private apply(changes: BoardChange[], input: RunInput): number {
    const ordered = [
      ...changes.filter((change) => change.op === 'unlink'),
      ...changes.filter((change) => change.op !== 'unlink')
    ]
    let applied = 0
    this.deps.cards.holdingMerges(() => {
      for (const change of ordered) {
        try {
          if (this.applyOne(change, input)) applied++
        } catch (error) {
          this.deps.log.warn(`Could not apply a ${change.op} from the reasoner`, error)
        }
      }
    })
    return applied
  }

  /** Logs what Claude did, so a replay of the day can do it again without asking it. */
  private decided(cardId: string, links: string[], reason: string, change: DecisionChange): void {
    this.deps.store.recordDecision({
      ts: this.deps.clock.now(),
      actor: 'claude',
      cardId,
      links,
      reason,
      asked: this.asking,
      change
    })
  }

  private claudeBy(reason: string): ChangeBy {
    return { actor: 'claude', reason, ...(this.asking ? { asked: true } : {}) }
  }

  /** Notes why the store refused, so a plan I applied can say why it stopped. */
  private ok(result: { ok: true } | { ok: false; refused: ChangeRefusal }): boolean {
    if (!result.ok) this.refused = result.refused
    return result.ok
  }

  private applyOne(change: BoardChange, input: RunInput): boolean {
    const { store, cards } = this.deps
    const card = (ref: string): string | null => input.cards.get(ref) ?? null
    const topic = (ref: string): string | null => input.topics.get(ref) ?? null
    const linksOf = (id: string): string[] => store.getCard(id)?.links ?? []
    const allowed = (keys: string[]): string[] => keys.filter((key) => input.keys.has(key))
    const by = (reason: string, keys: string[] = []): ChangeBy => ({
      ...this.claudeBy(reason),
      eventIds: input.events
        .filter((event) => event.keys.some((key) => keys.includes(key)))
        .map((event) => event.id)
    })

    switch (change.op) {
      case 'create': {
        const links = keysForCard([], allowed(change.links))
        const place = allowedPlace(change.column, change.lane)
        if (!place) return false
        // An ask is about a thread; one with no thread I was shown can't be checked or closed.
        if (change.isAsk && !links.some((key) => key.startsWith('slack:'))) return false
        const existing = cards.openWithIdentity(links)[0]
        // I said the thread or PR is not mine; a new message in it doesn't change that.
        if (!existing && cards.dismissedFor(links)) return false
        if (existing) {
          const before = existing.links
          const fit = keysForCard(before, links)
          const made = cards.link(existing.id, fit, by(change.reason, fit))
          if (!made) return false
          this.decided(existing.id, before, change.reason, { op: 'link', keys: fit, spans: [] })
          if (change.ref) input.cards.set(change.ref, made.id)
          return true
        }
        const id = randomUUID()
        const label = change.label ?? (change.isAsk ? 'discussion' : null)
        const made = cards.create(
          {
            id,
            title: change.title,
            column: place.column,
            lane: place.lane,
            links,
            isAsk: change.isAsk,
            label
          },
          by(change.reason, links)
        )
        this.decided(id, links, change.reason, {
          op: 'create',
          title: change.title,
          column: place.column,
          lane: place.lane,
          isAsk: change.isAsk,
          label
        })
        if (change.ref) input.cards.set(change.ref, made.id)
        return true
      }
      case 'rename': {
        const id = card(change.cardId)
        if (!id) return false
        const links = linksOf(id)
        if (!this.ok(store.renameCard(id, change.title, by(change.reason)))) return false
        this.decided(id, links, change.reason, { op: 'rename', title: change.title })
        return true
      }
      case 'link': {
        const id = card(change.cardId)
        if (!id) return false
        const before = linksOf(id)
        const keys = keysForCard(before, allowed(change.keys))
        let ok = keys.length === 0 || cards.link(id, keys, by(change.reason, keys)) !== null
        const spanIds = change.spanIds.flatMap((ref) => input.spans.get(ref) ?? [])
        const spans: { start: number; end: number | null }[] = []
        for (const spanId of spanIds) {
          const span = store.getSpan(spanId)
          // Also a span linked to the wrong card: links by rules are guesses from keys.
          // Time I took off a card stays off.
          if (span && span.kind !== 'away' && span.cardId !== id && !store.isKeptOff(spanId)) {
            store.updateSpan(spanId, { cardId: id })
            spans.push({ start: span.start, end: span.end })
          }
        }
        if (spanIds.length > 0 && keys.length === 0) {
          ok = this.ok(store.addLinks(id, [], by(change.reason)))
        }
        const applied = ok && (keys.length > 0 || spanIds.length > 0)
        if (applied) this.decided(id, before, change.reason, { op: 'link', keys, spans })
        return applied
      }
      case 'unlink': {
        const id = card(change.cardId)
        if (!id) return false
        const before = linksOf(id)
        // Claude sees some keys shortened, so either form names the link.
        const keys = before.filter(
          (key) => change.keys.includes(key) || change.keys.includes(displayKey(key))
        )
        const taken = change.spanIds
          .flatMap((ref) => input.spans.get(ref) ?? [])
          .map((spanId) => store.getSpan(spanId))
          .filter((span): span is Span => span?.cardId === id)
        if (keys.length === 0 && taken.length === 0) return false
        if (!this.ok(store.removeLinks(id, keys, by(change.reason)))) return false
        for (const span of taken) store.updateSpan(span.id, { cardId: null })
        const spans = taken.map((span) => ({ start: span.start, end: span.end }))
        this.decided(id, before, change.reason, { op: 'unlink', keys, spans })
        // A key taken off is on its way to the card of its own work.
        for (const key of keys) input.keys.add(key)
        return true
      }
      case 'label': {
        const id = card(change.cardId)
        const current = id ? store.getCard(id) : null
        if (!id || !current || current.label === change.label) return false
        if (!this.ok(store.setLabel(id, change.label, by(change.reason)))) return false
        this.decided(id, current.links, change.reason, { op: 'label', label: change.label })
        return true
      }
      case 'move': {
        const id = card(change.cardId)
        const place = anyPlace(change.column, change.lane)
        if (!id || !place) return false
        const current = store.getCard(id)
        if (!current || (current.column === place.column && current.lane === place.lane)) {
          return false
        }
        if (!this.ok(store.moveCard(id, place.column, place.lane, by(change.reason)))) return false
        this.decided(id, current.links, change.reason, { op: 'move', ...place })
        if (place.lane === 'focused') this.deps.focused?.(id)
        return true
      }
      case 'merge': {
        const from = card(change.fromId)
        const into = card(change.intoId)
        if (!from || !into) return false
        const fromLinks = linksOf(from)
        const intoLinks = linksOf(into)
        if (!this.ok(store.mergeCards(from, into, by(change.reason)))) return false
        this.decided(from, fromLinks, change.reason, { op: 'merge', intoId: into, intoLinks })
        return true
      }
      case 'done': {
        const id = card(change.cardId)
        const current = id ? store.getCard(id) : null
        if (!id || !current || current.column === 'done') return false
        if (!this.ok(store.markDone(id, by(change.reason)))) return false
        this.decided(id, current.links, change.reason, { op: 'done' })
        return true
      }
      case 'dismiss': {
        const id = card(change.cardId)
        if (!id) return false
        const links = linksOf(id)
        if (!this.ok(store.dismissCard(id, by(change.reason)))) return false
        this.decided(id, links, change.reason, { op: 'dismiss' })
        return true
      }
      case 'createTopic': {
        const topicId = this.newTopic(change.name, change.reason, input, change.ref)
        this.intoTopic(change.cardIds, topicId, change.reason, input)
        return true
      }
      case 'renameTopic': {
        const topicId = topic(change.topicId)
        const current = topicId ? store.getTopic(topicId) : null
        if (!topicId || !current || current.name === change.name.trim()) return false
        const name = change.name.trim()
        if (
          !this.ok(applyTopicChange(store, topicId, { op: 'topicRename', name }, by(change.reason)))
        ) {
          return false
        }
        this.decided(topicId, [], change.reason, { op: 'topicRename', name })
        return true
      }
      case 'closeTopic': {
        const topicId = topic(change.topicId)
        const current = topicId ? store.getTopic(topicId) : null
        if (!topicId || !current || current.closedAt !== null) return false
        if (!this.ok(applyTopicChange(store, topicId, { op: 'topicClose' }, by(change.reason)))) {
          return false
        }
        this.decided(topicId, [], change.reason, { op: 'topicClose' })
        return true
      }
      case 'setTopic': {
        const topicId = change.topicId === null ? null : topic(change.topicId)
        if (change.topicId !== null && !topicId) return false
        return this.intoTopic([change.cardId], topicId, change.reason, input) > 0
      }
      case 'goalToTopic': {
        const id = card(change.cardId)
        const goal = id ? store.getCard(id) : null
        if (!id || !goal || !Goals.goalCards(store).has(id)) return false
        if (!this.asking && Object.values(goal.locks).some(Boolean)) return false
        const topicId = this.newTopic(change.name ?? goal.title, change.reason, input, change.ref)
        this.intoTopic(change.cardIds, topicId, change.reason, input)
        if (!this.ok(goalCardToTopic(store, id, topicId, by(change.reason)))) return false
        this.decided(id, goal.links, change.reason, { op: 'goalTopic', topicId })
        return true
      }
    }
  }

  /** Makes a topic for Claude and logs it, so a replay makes it under the same id. */
  private newTopic(name: string, reason: string, input: RunInput, ref?: string): string {
    const made = this.deps.store.createTopic({ id: randomUUID(), name }, this.claudeBy(reason))
    this.decided(made.id, [], reason, { op: 'topicCreate', name: made.name })
    if (ref) input.topics.set(ref, made.id)
    return made.id
  }

  /** Puts the cards in the topic (null: out of any); returns how many moved. */
  private intoTopic(
    refs: string[],
    topicId: string | null,
    reason: string,
    input: RunInput
  ): number {
    const { store } = this.deps
    let moved = 0
    for (const ref of refs) {
      const id = input.cards.get(ref)
      const current = id ? store.getCard(id) : null
      if (!id || !current || current.topicId === topicId) continue
      if (!this.ok(store.setCardTopic(id, topicId, this.claudeBy(reason)))) continue
      this.decided(id, current.links, reason, { op: 'topic', topicId })
      moved++
    }
    return moved
  }

  private saveState(): void {
    this.deps.store.setMeta(REASONER_STATE_KEY, {
      recent: this.recent,
      readTo: this.readTo,
      dueAt: this.dueAt
    })
  }
}

/** Any real place on the board: Claude may move a card anywhere. */
function anyPlace(column: Column, lane: Lane | null): { column: Column; lane: Lane | null } | null {
  if (column === 'in_progress') return lane ? { column, lane } : null
  return { column, lane: null }
}

/** A new card starts where work waits: Focus, agents and Done need it to exist first. */
function allowedPlace(
  column: Column,
  lane: Lane | null
): { column: Column; lane: Lane | null } | null {
  if (column === 'today') return { column, lane: null }
  if (column === 'in_progress' && (lane === 'waiting_me' || lane === 'waiting_others')) {
    return { column, lane }
  }
  return null
}

const LABEL_LIST = CARD_LABELS.map((label) => `  "${label}": ${LABEL_MEANINGS[label]}`).join('\n')

const INSTRUCTIONS = `You keep my work board true to what I'm really doing. It has a card for each
piece of work. Below is all the Board knows. Code has already linked things by matching keys
(branches, tickets, pull requests, threads); it can't judge, so it is sometimes wrong or misses
things. You judge, and you may correct what code did.

The aim: my time and every event end up on the card of the work they are really about.
- Match what I'm on and what happens (a pull request, a page, a ticket, a window, a session, a
  message, a meeting) against any card on the board, of any kind, open or done. Names, numbers,
  ticket keys, repos, branches and people in titles and text all count.
- Link time and keys to the right card, and move time that is on the wrong card.
- A shared word or theme is not a match. A generic place (a bot's DM, like "incident" or
  "jira"; an inbox, "Threads" or "Activity"; a channel for a whole area) is used for many
  things, so time there goes to a card only when something specific ties it: the same ticket,
  PR, thread, document, incident number or conversation. "incident (DM)" is not the
  "Incident 432 postmortem" card: incidents also mean on-call, other incidents and alerts.
  Leave such time on no card.
- Merge cards that are the same work, whatever their kinds and however many. But never merge
  cards that have different pull requests: each PR keeps its own card, so each one closes when
  its own PR does. Put such cards in the same topic instead. Two cards with the same title, or
  one title the start of the other (a herdr tab cuts long names with "…"), are the same work,
  and surely so when they also share a pane, session or ticket: merge the newer into the older.
- Split a card that holds two pieces of work, above all two pull requests: "unlink" the other
  work's keys (its PR, ticket, messages) from it, and "create" a card for that work with those
  keys, in the same topic. Each card then gets its own title and place. Two open cards that
  share a pull request, ticket, branch or thread are merged after your changes, so move a key,
  never copy it.
- Time on a card that is no work of any card (a bot, a notification, a quick look elsewhere):
  "unlink" its timeline entries ("spanIds") from the card, and it is on no card.
- Group cards that are clearly about the same thing into a topic: a short-lived chunk of work
  that several cards belong to, like "Onboarding" holding two PR reviews, the
  meeting about it and a Slack discussion. Signs: a shared ticket, a feature branch, a Slack
  group chat, a journal goal's points, a meeting about the work. A topic is narrower than a
  label (the kind of work) and than a Jira epic, which can be much bigger: a ticket's "parent"
  (its epic) is a hint, not a rule. Use an open topic that fits before making a new one. A card
  is in one topic at most.
- Close a topic when all its cards are done and nothing happened on it for a few days.
- Make a card for work I'm doing that has none, when it is clear.
- Give each card a short clear title (not a branch, tab or tool name), the label that fits the
  kind of work it mostly is, and the place it is in: waiting on someone else, or with me.
- Slack: a message reasonably likely to give me something to do is an ask: a review, a fix, a
  question I need to look into or think through. A quick question I can answer on the spot
  with a yes, a no or a few words ("Should we have the call at 16?") is not an ask: no card
  for it. Think about why the person sent it there: a PR link, or a request to no one by name, in a group DM
  I'm in is there for one of us to act on, so it is an ask for me unless someone else clearly
  took it. Thanks, FYIs, chatter and requests meant for someone else are not asks, nor are
  @here, @channel and @everyone on their own. For new asks, a card I dismiss is better than an
  ask I never see: in a close call, make the card. An ask's "messages" are its whole
  conversation: mark it "done" when it clearly reached a conclusion, by me or by others; when
  unsure, leave it open. Dismiss an ask that is clearly not for me. Other cards with Slack
  links show their latest few "messages": use them to tell when that work is finished.
When you reasonably suspect no change is needed, change nothing; otherwise make the change.

The data:
- "cards": the whole board, open cards first. A card with "goal" is a goal from my journal
  note, in my own words, and "goalPoints" are the parts I wrote under it: they say what the
  goal really is (its label too). Merge a goal into its work when one card clearly is that
  work. A goal only in an earlier day's note is often carried on by one in today's under other
  words: then they are one piece of work. When a goal card turns out to hold several pieces of
  work that each have their own card, use "goalToTopic": the goal becomes a topic with those
  cards in it, and its card goes.
- "topics": the open topics (and ones closed in the last days, marked "closed"), with their
  cards. A topic with "goal" is a journal goal with points: the points are its parts. A card's
  "topic" says which topic it is in. Code never puts cards in topics; you do.
- "events": Slack messages, pull requests and Jira tickets since you last looked. A ticket's
  "parent" is its Jira epic (or a sub-task's story); cards show the parents of their tickets.
- "activity": everything else since you last looked, one line each: the app and window in
  front, Chrome tabs, herdr panes and agents, git, my Claude Code sessions, IDE projects,
  journal goals, away. Keys in [brackets] can be used in "link". A herdr pane's
  claude-session key is the session running in it: link that key to tie the pane to a card.
- "timeline": today's stretches of my time, my agents' ("agent") and away, with the card each
  is on ("card": null for none).
- "current": what I'm on now, its keys, its timeline entry ("span") and its card.
- "sessions": my Claude Code sessions: what I asked, their title and the repos they edit; they
  say what the work really is better than the folder they run in. A session with "private"
  shows only the repos it is in: I work on them, and nothing else about it is shared.
- "agenda": today's calendar: time, title, its "meeting" key, the organiser, how many people
  and the kind of online link. Time in a meeting goes to the card with its key: the meeting's
  own card, which has no other keys. Never link a meeting key to any other card, not even its
  prep or the work it is about; the app refuses it. "tentative" ones I may well skip.

The labels:
${LABEL_LIST}

Rules for the answer:
- Use only the card ids, timeline ids and keys given below. "link" adds keys and moves the
  timeline entries in "spanIds" to the card. A new card's "ref" can be used as a later cardId.
- A new card goes in "today", or "in_progress" with lane "waiting_me" or "waiting_others".
- You may move any card, open or done, to any place: "today", "done", or "in_progress" with
  lane "focused", "agents", "waiting_me", "waiting_others", "ongoing" or "parked". Code moves
  cards on facts (what I'm on, an agent working, a merged PR, a closed ticket); move a card
  when it is clearly in the wrong place, such as Agents working with no agent working, or work
  that is clearly finished. Mark any card "done" when its work is clearly finished. "intoId"
  is the card that stays in a merge.
- "ongoing" is work that never really ends; a card with "ongoing": true has it as its home.
  Code brings it back there after I stop on it, and facts like a merged PR don't close it.
  Leave it there; I mark it done myself when I see no more work on it soon.
- "parked" is work I put aside until something changes or I have time. When I clearly start
  working on a parked card again, or something new needs me on it, move it out of Parked
  (to "waiting_me", or "waiting_others" when it waits on someone).
- Topics: "createTopic" makes one (its "ref" can be used as a later topicId) and may put cards
  in it at once; "setTopic" puts a card in a topic, or out of any with "topicId": null;
  "renameTopic" and "closeTopic" change a topic. Use only the topic ids given below. A card
  with "topic" in its "locked", or a topic with "locked", is mine: leave it.
- "placedByYou" says how long ago I put a card where it is. That was my call on what was
  known then: weigh it, and leave the card there unless something since says otherwise. With
  "place" in "locked" it is too recent and nothing new came in, so it stays.
- Never change a field in a card's "locked". Never change a card with place "Dismissed" or
  make a card for the same thing again: I rejected it. Dismissing says that ask was not mine,
  not that its subject is: a later message that asks something new of me about it (a PR sent
  to me directly to review, a new question) is a new ask. Make it a new card, linked to the
  new messages only.
- Each reason is one short plain sentence I will read on the card.

Answer with only a JSON object, no other text:
{"changes": [
  {"op": "create", "ref": "n1", "title": "...", "column": "today", "isAsk": true, "label": "discussion", "links": ["slack:..."], "reason": "..."},
  {"op": "rename", "cardId": "c1", "title": "...", "reason": "..."},
  {"op": "link", "cardId": "c1", "keys": [], "spanIds": ["s1"], "reason": "..."},
  {"op": "unlink", "cardId": "c1", "keys": ["pr:..."], "spanIds": [], "reason": "..."},
  {"op": "move", "cardId": "c1", "column": "in_progress", "lane": "waiting_others", "reason": "..."},
  {"op": "label", "cardId": "c1", "label": "code-review", "reason": "..."},
  {"op": "merge", "fromId": "c2", "intoId": "c1", "reason": "..."},
  {"op": "done", "cardId": "c4", "reason": "..."},
  {"op": "dismiss", "cardId": "c3", "reason": "..."},
  {"op": "createTopic", "ref": "n2", "name": "...", "cardIds": ["c1", "c5"], "reason": "..."},
  {"op": "setTopic", "cardId": "c6", "topicId": "t1", "reason": "..."},
  {"op": "renameTopic", "topicId": "t1", "name": "...", "reason": "..."},
  {"op": "closeTopic", "topicId": "t2", "reason": "..."},
  {"op": "goalToTopic", "cardId": "c7", "cardIds": ["c8", "c9"], "reason": "..."}
]}
Answer {"changes": []} when nothing needs to change.`

function cardMessages(store: BoardStore, card: Card): object {
  const messages = askThread(store, card.links, card.isAsk ? ASK_THREAD_MESSAGES : CARD_MESSAGES)
  if (messages.length === 0) return {}
  return {
    messages: messages.map(({ at, message }) => ({
      at: clockTime(at),
      author: message.authorIsMe ? 'me' : message.author,
      text: shorten(message.text, 200)
    }))
  }
}

/** e.g. "ABC-1100 Dark mode (Epic)". */
function parentText(parent: { key: string; summary: string; type: string | null }): string {
  return `${parent.key} ${shorten(parent.summary, 100)}${parent.type ? ` (${parent.type})` : ''}`
}

/** The Jira parents (epics) of the card's tickets, from the latest stored report of each. */
function ticketParents(store: BoardStore, card: Card): object {
  const parents = new Set<string>()
  for (const key of card.links) {
    if (!key.startsWith('ticket:')) continue
    const event = store.latestEventWithKey(key, { source: 'jira', kinds: ['issue'] })
    const parent = event ? payloadOf(JiraIssue, event)?.parent : null
    if (parent) parents.add(parentText(parent))
  }
  return parents.size > 0 ? { ticketParents: [...parents] } : {}
}

function goalFields(goal: { inLatestNote: boolean; points: string[] } | undefined): object {
  if (!goal) return {}
  return {
    goal: goal.inLatestNote ? "in today's note" : "only in an earlier day's note",
    ...(goal.points.length > 0 ? { goalPoints: goal.points } : {})
  }
}

/** The prompt and the id maps for one run. Private spans and full URLs outside work sites never get in. */
function placedByMe(store: BoardStore, cardId: string, now: number): { placedByYou?: string } {
  const at = store.placedByMe(cardId)
  return at === null ? {} : { placedByYou: `${duration(now - at)} ago` }
}

export function buildInput(
  store: BoardStore,
  settings: BoardSettings,
  events: BoardEvent[],
  now: number,
  observation: Observation | null = null
): RunInput {
  const cardRefs = new Map<string, string>()
  const spanRefs = new Map<string, string[]>()
  const keys = new Set<string>()

  const topicRefs = new Map<string, string>()
  const goalTopics = Goals.goalTopics(store)
  const shownTopics = [
    ...store.openTopics(),
    ...store.closedTopics(now - CLOSED_TOPIC_DAYS * 24 * HOUR_MS)
  ]
  shownTopics.forEach((topic, index) => topicRefs.set(`t${index + 1}`, topic.id))
  const topicRef = (topicId: string | null): string | null =>
    topicId === null ? null : ([...topicRefs].find(([, id]) => id === topicId)?.[0] ?? 'not shown')

  const goals = Goals.goalCards(store)
  const open = store.openCards()
  const closed = store.closedCards(Math.max(0, MAX_CARDS - open.length))
  const cards = [
    ...open.map((card, index) => {
      const ref = `c${index + 1}`
      cardRefs.set(ref, card.id)
      return {
        id: ref,
        title: card.title,
        place: placeName(card.column, card.lane),
        ...(card.ongoing ? { ongoing: true } : {}),
        ...(card.isAsk ? { isAsk: true } : {}),
        ...goalFields(goals.get(card.id)),
        ...(card.topicId ? { topic: topicRef(card.topicId) } : {}),
        links: card.links.map(displayKey),
        ...ticketParents(store, card),
        ...cardMessages(store, card),
        label: card.label,
        ...placedByMe(store, card.id, now),
        locked: (['place', 'title', 'label', 'topic'] as const).filter((lock) => card.locks[lock])
      }
    }),
    // Closed cards are kept short. A dismissed one gets no usable id: I rejected it, so it can't change.
    ...closed.map(({ card, dismissedAt }, index) => {
      const ref = dismissedAt === null ? `c${open.length + index + 1}` : `x${index + 1}`
      if (dismissedAt === null) cardRefs.set(ref, card.id)
      return {
        id: ref,
        title: card.title,
        place: dismissedAt === null ? 'Done' : 'Dismissed',
        ...(card.topicId && dismissedAt === null ? { topic: topicRef(card.topicId) } : {}),
        links: card.links.slice(0, 4).map(displayKey),
        ...(card.label ? { label: card.label } : {})
      }
    })
  ]
  const cardsIn = new Map<string, string[]>()
  for (const entry of cards) {
    const inTopic = (entry as { topic?: string | null }).topic
    if (inTopic) cardsIn.set(inTopic, [...(cardsIn.get(inTopic) ?? []), entry.id])
  }
  const topics = [...topicRefs].map(([refId, topicId]) => {
    const topic = shownTopics.find((each) => each.id === topicId)
    const locked = (['name', 'closed'] as const).filter((lock) => topic?.locks[lock])
    return {
      id: refId,
      name: topic?.name ?? '',
      ...(topic?.closedAt !== null ? { closed: true } : {}),
      ...goalFields(goalTopics.get(topicId)),
      cards: cardsIn.get(refId) ?? [],
      ...(locked.length > 0 ? { locked } : {})
    }
  })

  const shown: Record<string, unknown>[] = []
  const latest = new Map<string, Record<string, unknown>>()
  const work = events.filter((event) => WORK_SOURCES.includes(event.source))
  for (const event of work) {
    for (const key of event.keys)
      if (isIdentityKey(key) && !key.startsWith('branch:')) keys.add(key)
    const at = clockTime(event.ts)
    const slack = event.source === 'slack' ? payloadOf(SlackMessage, event) : null
    if (slack) {
      if (slack.isSelfNote) continue
      shown.push({
        source: 'slack',
        at,
        where: slack.channelName
          ? `#${slack.channelName}`
          : slack.isGroupDm
            ? slack.groupSize
              ? `a group DM of ${slack.groupSize} people`
              : 'a group DM'
            : slack.isDm
              ? 'a DM with just me'
              : slack.channelId,
        author: slack.authorIsMe ? 'me' : slack.author,
        ...(slack.mentionsMe ? { mentionsMe: true } : {}),
        ...(slack.mentionsMyGroup ? { mentionsMyGroup: true } : {}),
        ...(iWroteAfter(store, event, slack) ? { iWroteLater: true } : {}),
        text: shorten(slack.text, 400),
        thread: event.keys.find((key) => key.startsWith('slack:')) ?? null
      })
      continue
    }
    const pr = event.source === 'github' ? payloadOf(GithubPr, event) : null
    if (pr) {
      keys.add(`pr:${pr.url}`)
      latest.set(pr.url, {
        source: 'github',
        at,
        pr: `pr:${pr.url}`,
        title: pr.title,
        mine: pr.isMine,
        ...(pr.draft ? { draft: true } : {}),
        state: pr.state,
        reviewAskedOfMe: pr.reviewAskedOfMe,
        review: pr.reviewState,
        ci: pr.ci
      })
      continue
    }
    const issue = event.source === 'jira' ? payloadOf(JiraIssue, event) : null
    if (issue) {
      keys.add(`ticket:${issue.key.toUpperCase()}`)
      latest.set(issue.key, {
        source: 'jira',
        at,
        ticket: `ticket:${issue.key.toUpperCase()}`,
        summary: issue.summary,
        status: issue.status,
        ...(issue.parent ? { parent: parentText(issue.parent) } : {})
      })
    }
  }

  const ref = (cardId: string | null): string | null =>
    cardId === null ? null : ([...cardRefs].find(([, id]) => id === cardId)?.[0] ?? 'not shown')
  const daySpans = store.spansForDay(boardDay(now))
  const timeline = timelineEntries(daySpans, ref, settings).map((entry) => {
    spanRefs.set(String(entry.shown.id), entry.spanIds)
    return entry.shown
  })
  const openSpan = daySpans.find((span) => span.end === null && span.kind === 'me') ?? null
  const current = currentShown(
    openSpan,
    observation,
    ref,
    (spanId) => [...spanRefs].find(([, ids]) => ids.includes(spanId))?.[0] ?? null,
    settings,
    keys
  )
  const activity = activityLines(
    events.filter((event) => !WORK_SOURCES.includes(event.source)),
    settings,
    keys
  )

  const sessions = sessionsFor(store, cardRefs, spanRefs, settings).map((session) => {
    keys.add(session.key)
    return session.shown
  })

  const agenda = agendaShown(store, now, settings, keys)

  const data = {
    now: clockTime(now),
    cards,
    ...(topics.length > 0 ? { topics } : {}),
    events: [...shown, ...latest.values()],
    activity,
    timeline,
    ...(current ? { current } : {}),
    ...(sessions.length > 0 ? { sessions } : {}),
    ...(agenda.length > 0 ? { agenda } : {})
  }
  return {
    prompt: `${INSTRUCTIONS}\n\n\`\`\`json\n${formatData(data)}\n\`\`\`\n`,
    cards: cardRefs,
    topics: topicRefs,
    spans: spanRefs,
    keys,
    events
  }
}

/**
 * The Claude sessions of the cards and unlinked spans in the prompt, newest
 * first. Messages that match an ignore pattern stay out.
 */
function sessionsFor(
  store: BoardStore,
  cardRefs: Map<string, string>,
  spanRefs: Map<string, string[]>,
  settings: BoardSettings
): { key: string; shown: Record<string, unknown> }[] {
  const wanted = new Map<string, { cards: string[]; spans: string[] }>()
  const want = (key: string): { cards: string[]; spans: string[] } => {
    const entry = wanted.get(key) ?? { cards: [], spans: [] }
    wanted.set(key, entry)
    return entry
  }
  for (const [ref, cardId] of cardRefs) {
    const card = store.getCard(cardId)
    for (const key of card?.links ?? []) {
      if (key.startsWith('claude-session:')) want(key).cards.push(ref)
    }
  }
  for (const [ref, spanIds] of spanRefs) {
    const session = store.getSpan(spanIds[0] ?? '')?.context?.herdr?.session
    if (session) want(`claude-session:${session}`).spans.push(ref)
  }
  const found = [...wanted].flatMap(([key, refs]) => {
    const event = store.latestEventWithKey(key, { source: 'claude', kinds: ['session'] })
    const session = event ? payloadOf(ClaudeSession, event) : null
    return session ? [{ key, refs, session }] : []
  })
  return found
    .sort((a, b) => b.session.updatedAt - a.session.updatedAt)
    .slice(0, MAX_SESSIONS)
    .map(({ key, refs, session }) => {
      const where = {
        session: key,
        ...(refs.cards.length > 0 ? { cards: refs.cards } : {}),
        ...(refs.spans.length > 0 ? { spans: refs.spans } : {})
      }
      const shut = privateRepos(session, settings)
      if (shut.length > 0) return { key, shown: { ...where, private: shut } }
      return {
        key,
        shown: {
          ...where,
          title: sharedTitle(session.title, settings.ignoreTitlePatterns),
          runsIn: session.cwd ? folderName(session.cwd) : null,
          repos: session.repos.map((repo) => ({
            repo: folderName(repo.repoPath),
            branch: repo.branch,
            edits: repo.edits
          })),
          myMessages: session.prompts.filter(
            (prompt) => !isIgnored(prompt, settings.ignoreTitlePatterns)
          )
        }
      }
    })
}

/**
 * Today's meetings from the latest calendar agenda, without bodies or notes.
 * All-day, cancelled, declined and private events stay out.
 */
function agendaShown(
  store: BoardStore,
  now: number,
  settings: BoardSettings,
  keys: Set<string>
): Record<string, unknown>[] {
  const event = store.latestEvent('calendar', 'agenda', dayRange(boardDay(now)).start)
  const agenda = event ? payloadOf(CalendarAgenda, event) : null
  if (!agenda) return []
  const shown = agenda.events
    .filter((each) => !each.allDay && !each.cancelled && each.myResponse !== 'declined')
    .flatMap((each) => {
      const title = sharedTitle(each.private ? null : each.title, settings.ignoreTitlePatterns)
      const key = title ? meetingKeyOf(each) : null
      return title && key ? [{ each, title, key }] : []
    })
    .sort((a, b) => a.each.start - b.each.start)
  const later = shown.filter(({ each }) => each.end > now)
  const past = shown.filter(({ each }) => each.end <= now)
  const kept = [...past.slice(Math.max(0, past.length - (MAX_AGENDA - later.length))), ...later]
  return kept.slice(0, MAX_AGENDA).map(({ each, title, key }) => {
    keys.add(key)
    const organizer = each.organizedByMe ? 'me' : each.organizer
    return {
      at: `${clockTime(each.start)}–${clockTime(each.end)}`,
      title,
      meeting: key,
      ...(organizer ? { organizer: shorten(organizer, 60) } : {}),
      ...(each.attendees > 0 ? { people: each.attendees } : {}),
      ...(each.meetingLink ? { online: each.meetingLink } : {}),
      ...(countsAsMeeting(each) ? {} : { tentative: true })
    }
  })
}

/** A title that may be sent to Claude, cut short; null when it is empty or matches an ignore pattern. */
export function sharedTitle(
  title: string | null | undefined,
  ignoreTitlePatterns: readonly string[]
): string | null {
  return title && !isIgnored(title, ignoreTitlePatterns) ? shorten(title, 120) : null
}

/** The JSON in the answer (bare, or in a ```json block), checked against `BoardChanges`. */
export function parseChanges(
  text: string
): { ok: true; changes: BoardChange[]; places: HerdrPlaceAnswer[] } | { ok: false; error: string } {
  const parsed = parseAnswer(text)
  return parsed.ok ? { ok: true, changes: parsed.changes, places: parsed.places } : parsed
}

function parseAnswer(
  text: string
):
  | { ok: true; changes: BoardChange[]; places: HerdrPlaceAnswer[]; message?: string }
  | { ok: false; error: string } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1]
  const body = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return { ok: false, error: 'no JSON object in it' }
  }
  const parsed = BoardChanges.safeParse(json)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'bad shape' }
  return {
    ok: true,
    changes: parsed.data.changes,
    places: parsed.data.places,
    message: parsed.data.message
  }
}
/** Plans kept for Apply. */
const MAX_PROPOSALS = 5
const ASK_LOOKBACK_MS = HOUR_MS

/**
 * What I was doing lately, so an ask can be about it ("the pane checking
 * this PR"). The pane list only comes when it changes, so the day's latest
 * comes too.
 */
/**
 * My last hour, and the events about the links my request names however old
 * they are: "make a card for this Slack message" needs that message.
 */
function askEvents(store: BoardStore, now: number, named: string[]): BoardEvent[] {
  const since = now - ASK_LOOKBACK_MS
  const recent = store.latestEventsSince(since, MAX_INBOX)
  const panes = store.latestEvent('herdr', 'panes', dayRange(boardDay(now)).start)
  const seen = new Set(recent.map((event) => event.id))
  const older = [
    ...(panes && panes.ts < since ? [panes] : []),
    ...named.flatMap((key) => store.eventsWithKey(key).slice(-MAX_EVENTS_PER_NAMED_LINK))
  ].filter((event) => !seen.has(event.id) && seen.add(event.id))
  return [...older.sort((a, b) => a.ts - b.ts), ...recent]
}

/** Enough to tell what a named link is about and where it stands. */
const MAX_EVENTS_PER_NAMED_LINK = 20

function stretches(count: number): string {
  return count === 1 ? '1 stretch of time' : `${count} stretches of time`
}

/** Why a step of a plan I applied was refused, said plainly. */
function refusalText(refused: ChangeRefusal | null): string {
  switch (refused) {
    case 'missing':
      return 'a card or topic in it is gone, or the topic is closed'
    case 'locked':
      return 'a part of the card you set by hand is locked'
    case 'not-an-ask':
      return 'only you can dismiss a card that is not an ask'
    default:
      return "the board's own checks did not allow it (a card it names may be gone or done, or a link it adds is one the AI was not shown)"
  }
}

class StepRefused extends Error {
  constructor(readonly step: string) {
    super(`Refused: ${step}`)
  }
}

function askSection(text: string, ref: string | null, namesLinks: boolean): string {
  return `I'm asking you directly${ref ? `, about card ${ref}` : ''}. My words, between the lines:
---
${text.trim()}
---
"events" and "activity" here are my last hour, for what I may be talking about${
    namesLinks
      ? ', and what is known about the links I name, from any time. You may link those'
      : ''
  }.
Do what I ask, and only that: none of the usual upkeep. Your changes come to me as a plan I
approve, and then all of them apply together, or none if one is refused. List only changes
that change something. Add "message": one short plain sentence for me about the plan. When you
can't do it, answer {"message": "<why>", "changes": []}.
`
}

/** One change as I read it in the plan, before it applies: titles as they are now. */
function stepText(
  change: BoardChange,
  input: RunInput,
  all: BoardChange[],
  store: BoardStore
): string {
  const title = (ref: string): string => {
    const made = all.find((each) => each.op === 'create' && each.ref === ref)
    if (made?.op === 'create') return `"${made.title}"`
    const id = input.cards.get(ref)
    const card = id ? store.getCard(id) : null
    return card ? `"${card.title}"` : `card ${ref}`
  }
  const topicName = (ref: string): string => {
    const made = all.find((each) => each.op === 'createTopic' && each.ref === ref)
    if (made?.op === 'createTopic') return `"${made.name}"`
    const id = input.topics.get(ref)
    const topic = id ? store.topicsById([id])[0] : null
    return topic ? `"${topic.name}"` : `topic ${ref}`
  }
  switch (change.op) {
    case 'create': {
      const links = change.links.length > 0 ? `, with ${keysText(change.links)}` : ''
      return `Add "${change.title}" to ${placeName(change.column, change.lane)}${links}`
    }
    case 'rename':
      return `Rename ${title(change.cardId)} to "${change.title}"`
    case 'link': {
      const time = change.spanIds.length > 0 ? stretches(change.spanIds.length) : ''
      const what = [change.keys.length > 0 ? keysText(change.keys) : '', time].filter(Boolean)
      return `Link ${what.join(' and ')} to ${title(change.cardId)}`
    }
    case 'unlink': {
      const time = change.spanIds.length > 0 ? stretches(change.spanIds.length) : ''
      const what = [change.keys.length > 0 ? keysText(change.keys) : '', time].filter(Boolean)
      return `Take ${what.join(' and ')} off ${title(change.cardId)}`
    }
    case 'label':
      return `Label ${title(change.cardId)} ${LABEL_NAMES[change.label]}`
    case 'move':
      return `Move ${title(change.cardId)} to ${placeName(change.column, change.lane)}`
    case 'merge':
      return `Merge ${title(change.fromId)} into ${title(change.intoId)}`
    case 'done':
      return `Mark ${title(change.cardId)} done`
    case 'dismiss':
      return `Dismiss ${title(change.cardId)}`
    case 'createTopic': {
      const cards = change.cardIds.map(title).join(', ')
      return `Make the topic "${change.name}"${cards ? `, with ${cards}` : ''}`
    }
    case 'renameTopic':
      return `Rename the topic ${topicName(change.topicId)} to "${change.name}"`
    case 'closeTopic':
      return `Close the topic ${topicName(change.topicId)}`
    case 'setTopic':
      return change.topicId
        ? `Put ${title(change.cardId)} in the topic ${topicName(change.topicId)}`
        : `Take ${title(change.cardId)} out of its topic`
    case 'goalToTopic':
      return `Turn the goal ${title(change.cardId)} into a topic`
  }
}

/** "PR #512, ABC-456 and 3 Slack messages". */
function keysText(keys: string[]): string {
  const slack = keys.filter((key) => key.startsWith('slack:')).length
  const named = keys
    .filter((key) => !key.startsWith('slack:'))
    .map((key) => {
      const pr = /^pr:.*\/pull\/(\d+)/.exec(key)
      return pr ? `PR #${pr[1]}` : keyName(key)
    })
  if (slack > 0) named.push(slack === 1 ? '1 Slack message' : `${slack} Slack messages`)
  if (named.length < 2) return named[0] ?? ''
  return `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Slack, GitHub and Jira: shown one by one with their details; everything else as activity lines. */
const WORK_SOURCES: readonly string[] = ['slack', 'github', 'jira']

/**
 * The prompt's JSON: valid JSON, but the long lists (activity, timeline) one
 * item per line, which keeps the prompt about a third smaller.
 */
function formatData(data: Record<string, unknown>): string {
  const compact = new Set(['activity', 'timeline', 'events', 'agenda'])
  const parts = Object.entries(data).map(([key, value]) => {
    if (compact.has(key) && Array.isArray(value)) {
      if (value.length === 0) return ` "${key}": []`
      return ` "${key}": [\n${value.map((item) => `  ${JSON.stringify(item)}`).join(',\n')}\n ]`
    }
    return ` "${key}": ${JSON.stringify(value, null, 1).replace(/\n/g, '\n ')}`
  })
  return `{\n${parts.join(',\n')}\n}`
}

/** A rough count, for the log: about four characters a token. */
function promptTokens(prompt: string): number {
  return Math.round(prompt.length / 4)
}
