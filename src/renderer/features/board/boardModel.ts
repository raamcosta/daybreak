import {
  workStart,
  isWorkContext,
  boardDay,
  CARD_COLOURS,
  LABEL_NAMES,
  parseBranchKey,
  parseKey,
  parseMeetingKey,
  type Actor,
  type BoardSnapshot,
  type Card,
  type Column,
  type Lane,
  type LabelTimeKey,
  type LinkInfo,
  type LinkKind,
  type Span,
  type TrailEntry
} from '@shared/board'

/** A place on the board: a column, and a lane when it is "In progress". */
export interface Place {
  column: Column
  lane: Lane | null
}

export const PLACES: Place[] = [
  { column: 'today', lane: null },
  { column: 'in_progress', lane: 'focused' },
  { column: 'in_progress', lane: 'agents' },
  { column: 'in_progress', lane: 'waiting_me' },
  { column: 'in_progress', lane: 'waiting_others' },
  { column: 'in_progress', lane: 'ongoing' },
  { column: 'in_progress', lane: 'parked' },
  { column: 'done', lane: null }
]

export function samePlace(card: Place, place: Place): boolean {
  return card.column === place.column && (card.column !== 'in_progress' || card.lane === place.lane)
}

/** The CSS colour of a task: `--t1` to `--t6`. */
export function taskColour(colour: number): string {
  return `var(--t${(((colour % CARD_COLOURS) + CARD_COLOURS) % CARD_COLOURS) + 1})`
}

/** Grey for time not linked to a task. */
export const UNLINKED_COLOUR = 'var(--input)'

/** The bar on a card: green when done, grey for asks and cards not started, else the task's colour. */
export function cardBarColour(card: Card, msToday: number): string {
  if (card.column === 'done') return 'var(--success)'
  if (card.isAsk) return 'var(--input)'
  if (card.column === 'today' && msToday === 0) return 'var(--muted-foreground)'
  return taskColour(card.colour)
}

// ---------- Time ----------

const MINUTE = 60_000

/** e.g. "1h 05m", "38m", "0m". */
export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE))
  const hours = Math.floor(minutes / 60)
  if (hours === 0) return `${minutes}m`
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** e.g. "38 min", "2 h 5 min", for running text. */
export function formatMinutes(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE))
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${rest} min`
}

/** e.g. "09:05". */
export function formatClock(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** "13:05" on `day` (`YYYY-MM-DD`), "Fri 27 Nov 13:05" on any other day. */
export function formatWhen(ms: number, day: string): string {
  return boardDay(ms) === day ? formatClock(ms) : `${formatDay(boardDay(ms))} ${formatClock(ms)}`
}

// Made once: a new formatter for each date is slow enough to feel in a long list.
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short' })

/** "Fri 27 Nov" for `YYYY-MM-DD`. */
export function formatDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  const at = new Date(year, month - 1, date)
  return `${WEEKDAY.format(at)} ${date} ${MONTH.format(at)}`
}

/** "just now", "3 min ago", "2 h ago". */
export function formatAgo(ms: number, now: number): string {
  const minutes = Math.floor((now - ms) / MINUTE)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.floor(minutes / 60)} h ago`
}

/** The part of a span inside `[from, to)`, with an open span running up to `now`. */
export function spanMs(span: Span, now: number, from = -Infinity, to = Infinity): number {
  return Math.max(0, Math.min(span.end ?? now, now, to) - Math.max(span.start, from))
}

/** How far the clock moved since the snapshot, for open spans of mine. */
function sinceSnapshot(snapshot: BoardSnapshot, now: number): number {
  return Math.max(0, now - snapshot.at)
}

/** My time today on a card (or "Not linked" for null), running on for the card I'm on now. */
export function cardTime(snapshot: BoardSnapshot, cardId: string | null, now: number): number {
  const entry = snapshot.timeByCard.find((time) => time.cardId === cardId)
  const live =
    snapshot.now?.kind === 'me' && snapshot.now.cardId === cardId ? sinceSnapshot(snapshot, now) : 0
  return (entry?.ms ?? 0) + live
}

export interface LabelRow {
  key: LabelTimeKey
  name: string
  ms: number
}

/** My time today per card label, running on for what I'm on now. Not linked comes last. */
export function labelTimes(snapshot: BoardSnapshot, now: number): LabelRow[] {
  const byKey = new Map(snapshot.timeByLabel.map((entry) => [entry.label, entry.ms]))
  if (snapshot.now?.kind === 'me') {
    const card = snapshot.now.cardId
      ? snapshot.cards.find((each) => each.id === snapshot.now?.cardId)
      : undefined
    const key: LabelTimeKey = card
      ? (card.label ?? 'unlabelled')
      : isWorkContext(snapshot.now.context, snapshot.settings.workApps)
        ? 'work-no-card'
        : 'no-card'
    byKey.set(key, (byKey.get(key) ?? 0) + sinceSnapshot(snapshot, now))
  }
  const name = (key: LabelTimeKey): string =>
    key === 'no-card'
      ? 'Not linked to a task'
      : key === 'work-no-card'
        ? 'Work, not linked to a task'
        : key === 'unlabelled'
          ? 'No label'
          : LABEL_NAMES[key]
  const rank = (key: LabelTimeKey): number =>
    key === 'no-card' ? 3 : key === 'work-no-card' ? 2 : key === 'unlabelled' ? 1 : 0
  return [...byKey]
    .map(([key, ms]) => ({ key, name: name(key), ms }))
    .filter((row) => row.ms > 0)
    .sort((a, b) => rank(a.key) - rank(b.key) || b.ms - a.ms)
}

/** Agent time today on a card, running on while an agent works on it. */
export function agentTime(snapshot: BoardSnapshot, cardId: string, now: number): number {
  const entry = snapshot.timeByCard.find((time) => time.cardId === cardId)
  const live = snapshot.spans.some(
    (span) => span.kind === 'agent' && span.cardId === cardId && span.end === null
  )
    ? sinceSnapshot(snapshot, now)
    : 0
  return (entry?.agentMs ?? 0) + live
}

/** The agent span that is still going on this card, if any. */
export function openAgentSpan(snapshot: BoardSnapshot, cardId: string): Span | undefined {
  return snapshot.spans.find(
    (span) => span.kind === 'agent' && span.cardId === cardId && span.end === null
  )
}

export interface TimeRow {
  name: string
  ms: number
}

/** My time today on a card, per app, longest first. */
export function cardTimeByApp(snapshot: BoardSnapshot, cardId: string, now: number): TimeRow[] {
  const byApp = new Map<string, number>()
  for (const span of snapshot.spans) {
    if (span.kind !== 'me' || span.cardId !== cardId) continue
    const name = span.context?.app?.name ?? 'Other'
    byApp.set(name, (byApp.get(name) ?? 0) + spanMs(span, now))
  }
  return [...byApp]
    .map(([name, ms]) => ({ name, ms }))
    .filter((row) => row.ms > 0)
    .sort((a, b) => b.ms - a.ms)
}

export interface DayTotals {
  /** My time: on tasks, not linked, and private. */
  active: number
  /** Away and paused. */
  away: number
  /** When my first span started, if any. */
  since: number | null
}

/**
 * When my working day began (see `workStart`). Away and paused time before it
 * is the night, not a break, so it is not counted or drawn.
 */
export function dayBegan(snapshot: BoardSnapshot, now: number): number | null {
  return workStart(snapshot.spans, snapshot.date, now)
}

export function dayTotals(snapshot: BoardSnapshot, now: number): DayTotals {
  const since = dayBegan(snapshot, now)
  let active = 0
  let away = 0
  if (since === null) return { active, away, since }
  for (const span of snapshot.spans) {
    if (span.kind === 'agent') continue
    if (span.kind === 'away' || span.kind === 'paused') away += spanMs(span, now, since)
    else active += spanMs(span, now, since)
  }
  return { active, away, since }
}

const APP_COLOURS = ['var(--t1)', 'var(--t4)', 'var(--t5)', 'var(--t3)']
const APP_SLOTS = APP_COLOURS.length

export interface AppSlice extends TimeRow {
  colour: string
}

/** The biggest apps get a colour each; the rest are "Other", in grey. Private is always grey. */
export function appSlices(snapshot: BoardSnapshot, now: number): AppSlice[] {
  const live = snapshot.now?.kind === 'me' ? sinceSnapshot(snapshot, now) : 0
  const nowApp = snapshot.now?.context?.app?.name
  const rows = snapshot.timeByApp.map((row) => ({
    name: row.app,
    ms: row.ms + (row.app === nowApp ? live : 0)
  }))
  const named = rows.filter((row) => row.name !== 'Other' && row.name !== 'Private')
  const top = named.slice(0, APP_SLOTS)
  const otherMs = rows
    .filter((row) => !top.includes(row) && row.name !== 'Private')
    .reduce((sum, row) => sum + row.ms, 0)
  const privateMs = rows.find((row) => row.name === 'Private')?.ms ?? 0
  const slices: AppSlice[] = top.map((row, index) => ({ ...row, colour: APP_COLOURS[index] }))
  if (otherMs > 0) slices.push({ name: 'Other', ms: otherMs, colour: 'var(--input)' })
  if (privateMs > 0) slices.push({ name: 'Private', ms: privateMs, colour: 'var(--idle)' })
  return slices
}

// ---------- Trail ----------

/** A card's "Why it's here", newest first. */
export function trailOf(snapshot: BoardSnapshot, cardId: string): TrailEntry[] {
  return snapshot.trail.filter((entry) => entry.cardId === cardId).reverse()
}

export function latestTrail(snapshot: BoardSnapshot, cardId: string): TrailEntry | undefined {
  return snapshot.trail.findLast((entry) => entry.cardId === cardId)
}

export const ACTOR_NAMES: Record<Actor, string> = {
  you: 'You',
  claude: 'The AI',
  rules: 'A rule',
  event: 'An input'
}

// ---------- Links ----------

export interface LinkView {
  key: string
  kind: LinkKind | null
  /** For the detail pane's left column, e.g. "PR", "Branch". */
  kindName: string
  /** e.g. "PR #330", "fix/x", 'herdr "popup"'. */
  label: string
  /** Shown in mono: keys, branches, PR numbers. */
  mono: boolean
  /** Opens in the browser; null when there is no page. */
  url: string | null
  state: string | null
  tone: LinkInfo['tone']
  info: LinkInfo | undefined
  /** The herdr tab it is open in now, which the link can bring up; null when none. */
  tab: string | null
  /** What to call where it is open: the pane's name, else its tab's; null when not open. */
  where: string | null
  openInHerdr: boolean
  /** A Claude session whose pane is closed, which a click opens again in herdr. */
  resumable: boolean
}

const KIND_NAMES: Record<LinkKind, string> = {
  pr: 'PR',
  branch: 'Branch',
  ticket: 'Jira',
  slack: 'Slack',
  'claude-session': 'Claude',
  'herdr-pane': 'herdr',
  url: 'Link',
  meeting: 'Meeting'
}

const HERDR_STATES: Record<string, string> = {
  working: 'working',
  blocked: 'asked a question',
  done: 'finished',
  idle: 'idle'
}

function prNumber(url: string): string | null {
  return /\/pull\/(\d+)/.exec(url)?.[1] ?? null
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function linkView(key: string, info: LinkInfo | undefined): LinkView {
  const parsed = parseKey(key)
  const base = {
    key,
    kind: parsed?.kind ?? null,
    kindName: parsed ? KIND_NAMES[parsed.kind] : 'Link',
    state: info?.state ?? null,
    tone: info?.tone ?? 'neutral',
    info,
    tab: info?.pane?.tab ?? null,
    where: info?.pane?.name ?? info?.pane?.tab ?? null,
    openInHerdr: !!info?.pane,
    resumable: !info?.pane && !!info?.resumable
  }
  if (!parsed) return { ...base, label: key, mono: true, url: null }
  const { kind, value } = parsed
  switch (kind) {
    case 'pr': {
      const number = prNumber(value)
      return { ...base, label: number ? `PR #${number}` : 'Pull request', mono: true, url: value }
    }
    case 'branch':
      return { ...base, label: parseBranchKey(key)?.branch ?? value, mono: true, url: null }
    case 'ticket':
      return { ...base, label: value, mono: true, url: info?.url ?? null }
    case 'slack':
      return { ...base, label: slackLabel(info), mono: false, url: value }
    case 'claude-session':
      return {
        ...base,
        label: info?.title ? `Claude · ${info.title}` : 'Claude session',
        mono: false,
        url: null,
        state: info?.pane?.status
          ? (HERDR_STATES[info.pane.status] ?? info.pane.status)
          : info?.resumable && !info.pane
            ? 'closed'
            : null,
        tone:
          info?.pane?.status === 'working' || info?.pane?.status === 'blocked' ? 'agent' : 'neutral'
      }
    case 'herdr-pane':
      return {
        ...base,
        label: info?.title ? `herdr "${info.title}"` : 'herdr pane',
        mono: false,
        url: null,
        state: info?.state ? (HERDR_STATES[info.state] ?? info.state) : null
      }
    case 'url':
      return { ...base, label: siteOf(value), mono: false, url: value }
    case 'meeting': {
      const meeting = parseMeetingKey(key)
      const title = meeting ? meeting.title.charAt(0).toUpperCase() + meeting.title.slice(1) : null
      const label = meeting ? `${title} · ${formatDay(meeting.day)}` : 'Meeting'
      return { ...base, label, mono: false, url: null }
    }
  }
}

/** A message's own words say most; the conversation's name when there are none. */
function slackLabel(info: LinkInfo | undefined): string {
  const quote = info?.quote
  const words = quote?.text.split('\n')[0]?.trim()
  if (quote && words) return `${quote.author}: ${words}`
  return info?.title ? `Slack · ${info.title}` : 'Slack thread'
}

/** Slack links of one conversation, shown as one row that opens to its messages. */
export interface LinkGroup {
  key: string
  /** The conversation, e.g. "Group DM", "#release". */
  name: string
  label: string
  /** The newest message. */
  url: string
  links: LinkView[]
}

export type LinkRow = { link: LinkView } | { group: LinkGroup }

const SLACK_MESSAGE = /\/archives\/([^/]+)\/p(\d+)/

/** The order kinds of link are listed in, so all of one kind sit together. */
const KIND_ORDER: (LinkKind | null)[] = [
  'claude-session',
  'herdr-pane',
  'slack',
  'branch',
  'pr',
  'ticket',
  'meeting',
  'url',
  null
]

/** The kind of a row: a folded conversation is Slack. */
function rowKind(row: LinkRow): LinkKind | null {
  return 'link' in row ? row.link.kind : 'slack'
}

/** What the row's kind is called, as its first row of that kind says it. */
export function rowKindName(row: LinkRow): string {
  return 'link' in row ? row.link.kindName : KIND_NAMES.slack
}

/**
 * In a DM each message outside a thread is its own link, so one chat can bring
 * dozens: those of one conversation become one row, where the first of them was.
 * Rows of one kind sit together, in the order they were linked.
 */
export function linkRows(links: LinkView[]): LinkRow[] {
  const byChannel = new Map<string, LinkView[]>()
  for (const link of links) {
    const channel = link.kind === 'slack' ? SLACK_MESSAGE.exec(link.url ?? '')?.[1] : undefined
    if (channel) byChannel.set(channel, [...(byChannel.get(channel) ?? []), link])
  }
  const rows: LinkRow[] = []
  const placed = new Set<string>()
  for (const link of links) {
    const channel = link.kind === 'slack' ? SLACK_MESSAGE.exec(link.url ?? '')?.[1] : undefined
    const members = channel ? (byChannel.get(channel) ?? []) : []
    if (!channel || members.length < 2) {
      rows.push({ link })
      continue
    }
    if (placed.has(channel)) continue
    placed.add(channel)
    const sorted = [...members].sort((a, b) => messageTs(a) - messageTs(b))
    const name = members.find((member) => member.info?.title)?.info?.title ?? 'Slack'
    rows.push({
      group: {
        key: `slack-conversation:${channel}`,
        name,
        label: `${name} · ${members.length} messages`,
        url: sorted.at(-1)?.url ?? '',
        links: sorted
      }
    })
  }
  const rank = (row: LinkRow): number => KIND_ORDER.indexOf(rowKind(row))
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row)
}

/** One chip on a card on the board. */
export type ChipRow =
  | { agents: { count: number; title: string } }
  | { slack: { conversations: number; title: string } }
  | { link: LinkView }

/**
 * The card on the board is a summary, and the detail pane lists every link:
 * the agents in one chip, Slack in one chip, and each PR and ticket by name.
 * What else is linked, and the state of each, is in the details.
 */
export function chipRows(links: LinkView[]): ChipRow[] {
  const rows: ChipRow[] = []
  const agents = links.filter((link) => link.kind === 'claude-session')
  if (agents.length > 0)
    rows.push({
      agents: {
        count: agents.length,
        title: agents.length === 1 ? agents[0].label : `Claude · ${agents.length} agents`
      }
    })
  const conversations = linkRows(links.filter((link) => link.kind === 'slack'))
  if (conversations.length === 1) {
    const only = conversations[0]
    rows.push({
      slack: { conversations: 1, title: 'group' in only ? only.group.name : chipLabel(only.link) }
    })
  } else if (conversations.length > 1)
    rows.push({
      slack: {
        conversations: conversations.length,
        title: `Slack · ${conversations.length} conversations`
      }
    })
  for (const kind of ['pr', 'ticket'] as const)
    for (const link of links) if (link.kind === kind) rows.push({ link })
  return rows
}

export type DetailRow = LinkRow | { branches: LinkView[] }

/** A long run of branches says little one by one, so the detail pane folds them. */
export function detailRows(links: LinkView[]): DetailRow[] {
  const branches = links.filter((link) => link.kind === 'branch')
  return foldKind(linkRows(links), 'branch', branches, () => ({ branches }))
}

function foldKind<R, F>(rows: R[], kind: LinkKind, members: LinkView[], fold: () => F): (R | F)[] {
  if (members.length < 2) return rows
  const out: (R | F)[] = []
  let folded = false
  for (const row of rows) {
    const isKind =
      typeof row === 'object' &&
      row !== null &&
      'link' in row &&
      (row as { link: LinkView }).link.kind === kind
    if (!isKind) out.push(row)
    else if (!folded) {
      out.push(fold())
      folded = true
    }
  }
  return out
}

function messageTs(link: LinkView): number {
  return Number(SLACK_MESSAGE.exec(link.url ?? '')?.[2] ?? 0)
}

/** For a small chip: a Slack message says which conversation it is in, not what it says. */
export function chipLabel(link: LinkView): string {
  return link.kind === 'slack' ? (link.info?.title ?? 'Slack') : link.label
}

/**
 * A herdr pane link shows only while its pane is open: herdr never reuses a
 * pane id, so a closed one can't be opened and its name and status are old.
 * It is left out too when a Claude link of the card opens the same tab: the
 * Claude row says more (its title and status) and a click does the same.
 */
export function linkViews(snapshot: BoardSnapshot, card: Card): LinkView[] {
  const infos = new Map((snapshot.links ?? []).map((info) => [info.key, info]))
  const views = card.links.map((key) => linkView(key, infos.get(key)))
  const tabOf = (link: LinkView): string | null =>
    link.info?.pane ? `${link.info.pane.workspaceId}\n${link.info.pane.tabId}` : null
  const claudeTabs = new Set(views.filter((link) => link.kind === 'claude-session').map(tabOf))
  return views.filter((link) => {
    if (link.kind !== 'herdr-pane') return true
    const tab = tabOf(link)
    return tab !== null && !claudeTabs.has(tab)
  })
}

/** Where in herdr an agent of this card runs (pane name, else tab), if known. */
export function herdrTab(links: LinkView[]): string | null {
  return links.find((link) => link.where)?.where ?? null
}

/** The latest Slack message of an ask, if any. */
export function askQuote(links: LinkView[]): LinkInfo['quote'] {
  return links.find((link) => link.info?.quote)?.info?.quote ?? null
}

// ---------- Ribbon ----------

const HOUR = 60 * MINUTE

export interface RibbonRange {
  start: number
  end: number
}

/** 09:00 to 19:00 of the day, made wider to whole hours when spans fall outside. */
export function ribbonRange(snapshot: BoardSnapshot, now: number, dayStart: number): RibbonRange {
  const began = dayBegan(snapshot, now)
  // Only my day moves the left edge: a blip or an agent before it is the night.
  const start = Math.min(dayStart + 9 * HOUR, began ?? Infinity)
  let end = dayStart + 19 * HOUR
  for (const span of snapshot.spans) {
    if ((span.end ?? now) <= start) continue
    end = Math.max(end, Math.min(dayStart + 24 * HOUR, span.end ?? now))
  }
  const floorHour = (ms: number): number => dayStart + Math.floor((ms - dayStart) / HOUR) * HOUR
  const ceilHour = (ms: number): number => dayStart + Math.ceil((ms - dayStart) / HOUR) * HOUR
  return { start: floorHour(start), end: ceilHour(end) }
}

/** The closest the ribbon zooms in: a quarter of an hour across the whole bar. */
const MIN_VIEW = 15 * MINUTE

/**
 * Zooms `view` by `factor` (below 1 zooms in) around the point `anchor` of
 * the way across it (0 to 1), kept inside `range`.
 */
export function zoomView(
  range: RibbonRange,
  view: RibbonRange,
  anchor: number,
  factor: number
): RibbonRange {
  const full = range.end - range.start
  const width = Math.min(full, Math.max(MIN_VIEW, (view.end - view.start) * factor))
  const at = view.start + (view.end - view.start) * anchor
  return clampView(range, at - width * anchor, width)
}

/** Moves `view` along by `fraction` of its width, kept inside `range`. */
export function panView(range: RibbonRange, view: RibbonRange, fraction: number): RibbonRange {
  const width = view.end - view.start
  return clampView(range, view.start + width * fraction, width)
}

function clampView(range: RibbonRange, start: number, width: number): RibbonRange {
  const from = Math.min(Math.max(start, range.start), range.end - width)
  return { start: from, end: from + width }
}

const TICK_STEPS = [5, 10, 15, 30, 60, 120].map((minutes) => minutes * MINUTE)

/**
 * Time marks for the view: whole hours when it shows the day, and finer
 * steps as it zooms in, about a dozen at most. Labels show minutes when the
 * step is under an hour.
 */
export function ribbonTicks(view: RibbonRange, dayStart: number): { at: number; label: string }[] {
  const width = view.end - view.start
  const step = TICK_STEPS.find((each) => width / each <= 12) ?? TICK_STEPS[TICK_STEPS.length - 1]
  const ticks: { at: number; label: string }[] = []
  const first = dayStart + Math.ceil((view.start - dayStart) / step) * step
  for (let at = first; at < view.end; at += step) {
    const date = new Date(at)
    const hours = String(date.getHours()).padStart(2, '0')
    ticks.push({ at, label: step < HOUR ? formatClock(at) : hours })
  }
  return ticks
}
