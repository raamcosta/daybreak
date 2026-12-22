import { parseArgs } from 'node:util'
import {
  boardDay,
  CARD_LABELS,
  CardLabel,
  keyFromPaste,
  LANES,
  placeName,
  type Card,
  type Column,
  type Lane,
  type Span
} from '@shared/board'
import type { BoardActions } from '../board/actions'
import { clockTime } from '../board/engine/text'

/** What the command line prints, and its exit code. */
export interface CommandResult {
  stdout: string
  stderr: string
  code: number
}

/** The part of the Board the command line uses. */
export type CommandActions = Pick<
  BoardActions,
  | 'snapshot'
  | 'addCard'
  | 'moveCard'
  | 'markDone'
  | 'dismissAsk'
  | 'renameCard'
  | 'linkCard'
  | 'unlinkCard'
  | 'labelCard'
  | 'mergeCard'
  | 'linkTime'
  | 'unlinkTime'
  | 'markAway'
>

/** An id this short could fit many cards. */
const MIN_ID_PREFIX = 4

const PLACES: Record<string, { column: Column; lane: Lane | null }> = {
  today: { column: 'today', lane: null },
  done: { column: 'done', lane: null },
  focused: { column: 'in_progress', lane: 'focused' },
  agents: { column: 'in_progress', lane: 'agents' },
  'waiting-me': { column: 'in_progress', lane: 'waiting_me' },
  'waiting-others': { column: 'in_progress', lane: 'waiting_others' },
  ongoing: { column: 'in_progress', lane: 'ongoing' },
  parked: { column: 'in_progress', lane: 'parked' }
}

const BOARD_HELP = `daybreak board: the cards on the Board

  daybreak board list [--done] [--json]    The cards, by place. --done adds done ones.
  daybreak board show <card> [--json]      One card and its links.
  daybreak board add <title> [--place <place>] [--link <link>]... [--label <label>]
  daybreak board move <card> <place>
  daybreak board done <card>
  daybreak board dismiss <card>            Not mine: off the board for good.
  daybreak board rename <card> <title>
  daybreak board link <card> <link>...
  daybreak board unlink <card> <link>...
  daybreak board label <card> <label|none>
  daybreak board merge <card>... --into <card>
                                           The cards go into the --into card, which keeps its
                                           title and place; their links, time and history move.

  <card>  a card id, or the start of one (at least ${MIN_ID_PREFIX} characters).
  <link>  a web link (GitHub PR, Slack, Jira, any page) or a ticket key like ABC-101.
  Places: ${Object.keys(PLACES).join(', ')}.
  Labels: ${CARD_LABELS.join(', ')}.

  Every change counts as made by you, as if you made it on the Board.
`

const TIME_HELP = `daybreak time: today's timeline ("Your day")

  daybreak time list [--json]              My stretches of time today, with the task each is on.
  daybreak time link <stretch>... --to <card>
                                           Put the time on a card.
  daybreak time unlink <stretch>...        Take the time off its card, for good: the Board
                                           and its Claude leave it off.
  daybreak time away <stretch>...          I was away from the Mac then, though it saw me.

  <stretch>  a stretch id from \`daybreak time list\`, or the start of one (at least ${MIN_ID_PREFIX}
             characters). Only stretches that have ended can be unlinked or marked away.
`

/** Every group of commands, each with its part of the manual. */
const GROUPS = ['board', 'time'] as const

const MANUAL = `Usage: daybreak <group> <command> [options]

Talks to the running Daybreak app. \`daybreak help\`, or --help anywhere, prints this.
Exit codes: 0 done, 1 Daybreak refused or isn't running, 2 a wrong command line.

${BOARD_HELP}
${TIME_HELP}`

class UsageError extends Error {}

/** Runs one `daybreak` command line against the app. */
export function runCommand(
  args: string[],
  actions: CommandActions,
  now: () => number = Date.now
): CommandResult {
  if (wantsHelp(args)) return { stdout: MANUAL, stderr: '', code: 0 }
  try {
    let stdout: string
    if (args[0] === 'board') stdout = boardCommand(args.slice(1), actions, now)
    else if (args[0] === 'time') stdout = timeCommand(args.slice(1), actions, now)
    else throw new UsageError(`Unknown command: ${args[0]}`)
    return { stdout, stderr: '', code: 0 }
  } catch (error) {
    if (error instanceof UsageError) {
      return { stdout: '', stderr: `${error.message}\n\n${MANUAL}`, code: 2 }
    }
    return {
      stdout: '',
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
      code: 1
    }
  }
}

/**
 * Nothing, "help" where a group or command goes, or -h/--help before a "--".
 * A title or link that is "help" comes later on the line, so it is not asked for help.
 */
function wantsHelp(args: string[]): boolean {
  const options = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length)
  if (options.some((arg) => arg === '--help' || arg === '-h')) return true
  const [group, command] = args
  return (
    group === undefined ||
    group === 'help' ||
    (GROUPS.includes(group as (typeof GROUPS)[number]) &&
      (command === undefined || command === 'help'))
  )
}

function timeCommand(args: string[], actions: CommandActions, now: () => number): string {
  const [command, ...rest] = args
  const snapshot = (): { cards: Card[]; spans: Span[] } => actions.snapshot(boardDay(now()))
  switch (command) {
    case 'list': {
      const { values } = parse(rest, { json: { type: 'boolean' } }, 0)
      const { cards, spans } = snapshot()
      const titles = new Map(cards.map((card) => [card.id, card.title]))
      const mine = spans.filter((span) => span.kind !== 'agent')
      if (values.json) {
        return json(
          mine.map((span) => ({
            id: span.id,
            start: new Date(span.start).toISOString(),
            end: span.end === null ? null : new Date(span.end).toISOString(),
            kind: span.kind,
            label: span.label,
            cardId: span.cardId,
            cardTitle: span.cardId ? (titles.get(span.cardId) ?? null) : null
          }))
        )
      }
      if (mine.length === 0) return 'No time today yet.\n'
      return mine.map((span) => `${stretchLine(span, titles)}\n`).join('')
    }
    case 'link': {
      const { values, positionals } = parse(rest, { to: { type: 'string' } }, 1, true)
      const to = stringOf(values.to)
      if (!to) throw new UsageError('Say which card the time goes on, with --to <card>.')
      const { cards, spans } = snapshot()
      const card = findCard(cards, to)
      return positionals
        .map((ref) => {
          const span = findStretch(spans, ref)
          actions.linkTime({ spanId: span.id, cardId: card.id })
          return `Put ${when(span)} on "${card.title}"\n`
        })
        .join('')
    }
    case 'unlink':
    case 'away': {
      const { positionals } = parse(rest, {}, 1, true)
      const { spans } = snapshot()
      return positionals
        .map((ref) => {
          const span = findStretch(spans, ref)
          if (command === 'away') {
            actions.markAway({ spanId: span.id })
            return `Marked ${when(span)} as away\n`
          }
          actions.unlinkTime({ spanId: span.id })
          return `Took ${when(span)} off its card\n`
        })
        .join('')
    }
    default:
      throw new UsageError(`Unknown command: time ${command}`)
  }
}

function boardCommand(args: string[], actions: CommandActions, now: () => number): string {
  const [command, ...rest] = args
  const cards = (): Card[] => actions.snapshot(boardDay(now())).cards
  switch (command) {
    case 'list': {
      const { values } = parse(rest, { done: { type: 'boolean' }, json: { type: 'boolean' } }, 0)
      const shown = cards().filter((card) => values.done || card.column !== 'done')
      return values.json ? json(shown.map(cardJson)) : listText(shown)
    }
    case 'show': {
      const { values, positionals } = parse(rest, { json: { type: 'boolean' } }, 1)
      const card = findCard(cards(), positionals[0])
      return values.json ? json(cardJson(card)) : cardText(card)
    }
    case 'add': {
      const { values, positionals } = parse(
        rest,
        {
          place: { type: 'string' },
          link: { type: 'string', multiple: true },
          label: { type: 'string' }
        },
        1,
        true
      )
      const title = positionals.join(' ').trim()
      if (!title) throw new UsageError('A card needs a title.')
      const place = placeOf(stringOf(values.place) ?? 'today')
      const keys = listOf(values.link).map(linkOf)
      const label = values.label === undefined ? undefined : labelOf(String(values.label))
      const card = actions.addCard({ title, column: place.column, lane: place.lane })
      for (const key of keys) actions.linkCard({ cardId: card.id, key })
      if (label) actions.labelCard({ cardId: card.id, label })
      return `Added ${card.id} "${card.title}" to ${placeName(place.column, place.lane)}\n`
    }
    case 'move': {
      const [ref, where] = parse(rest, {}, 2).positionals
      const card = findCard(cards(), ref)
      const place = placeOf(where)
      if (place.column === 'done') actions.markDone(card.id)
      else actions.moveCard({ cardId: card.id, column: place.column, lane: place.lane })
      return `Moved "${card.title}" to ${placeName(place.column, place.lane)}\n`
    }
    case 'done': {
      const card = findCard(cards(), parse(rest, {}, 1).positionals[0])
      actions.markDone(card.id)
      return `Marked "${card.title}" done\n`
    }
    case 'dismiss': {
      const card = findCard(cards(), parse(rest, {}, 1).positionals[0])
      actions.dismissAsk(card.id)
      return `Dismissed "${card.title}"\n`
    }
    case 'rename': {
      const { positionals } = parse(rest, {}, 2, true)
      const card = findCard(cards(), positionals[0])
      const title = positionals.slice(1).join(' ').trim()
      if (!title) throw new UsageError('A card needs a title.')
      actions.renameCard({ cardId: card.id, title })
      return `Renamed "${card.title}" to "${title}"\n`
    }
    case 'link':
    case 'unlink': {
      const { positionals } = parse(rest, {}, 2, true)
      const card = findCard(cards(), positionals[0])
      const keys = positionals.slice(1).map(linkOf)
      for (const key of keys) {
        if (command === 'link') actions.linkCard({ cardId: card.id, key })
        else actions.unlinkCard({ cardId: card.id, key })
      }
      const verb = command === 'link' ? 'Linked' : 'Unlinked'
      return keys
        .map((key) => `${verb} ${key} ${command === 'link' ? 'to' : 'from'} "${card.title}"\n`)
        .join('')
    }
    case 'merge': {
      const { values, positionals } = parse(rest, { into: { type: 'string' } }, 1, true)
      const intoRef = stringOf(values.into)
      if (!intoRef) throw new UsageError('Say which card they go into, with --into <card>.')
      const all = cards()
      const into = findCard(all, intoRef)
      const merged = positionals.map((ref) => findCard(all, ref))
      if (merged.some((card) => card.id === into.id)) {
        throw new UsageError('A card can not be merged into itself.')
      }
      const once = [...new Map(merged.map((card) => [card.id, card])).values()]
      for (const card of once) actions.mergeCard({ cardId: card.id, intoId: into.id })
      return once.map((card) => `Merged "${card.title}" into "${into.title}"\n`).join('')
    }
    case 'label': {
      const [ref, name] = parse(rest, {}, 2).positionals
      const card = findCard(cards(), ref)
      const label = name === 'none' ? null : labelOf(name)
      actions.labelCard({ cardId: card.id, label })
      return label ? `Labelled "${card.title}" ${label}\n` : `Took the label off "${card.title}"\n`
    }
    default:
      throw new UsageError(`Unknown board command: ${command}`)
  }
}

type Options = NonNullable<Parameters<typeof parseArgs>[0]>['options']

interface Parsed {
  values: Record<string, string | boolean | string[] | undefined>
  positionals: string[]
}

/** `count` positionals at least; `more` lets a title or a list of links run on. */
function parse(args: string[], options: Options, count: number, more = false): Parsed {
  let parsed: Parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const { positionals } = parsed
  if (positionals.length < count) throw new UsageError('Missing an argument.')
  if (!more && positionals.length > count) {
    throw new UsageError(`Unexpected argument: ${positionals[count]}`)
  }
  return parsed
}

function stringOf(value: Parsed['values'][string]): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function listOf(value: Parsed['values'][string]): string[] {
  return Array.isArray(value) ? value : []
}

function findCard(cards: Card[], ref: string | undefined): Card {
  const id = ref?.trim() ?? ''
  const exact = cards.find((card) => card.id === id)
  if (exact) return exact
  if (id.length < MIN_ID_PREFIX) throw new Error(`No card with the id "${id}"`)
  const found = cards.filter((card) => card.id.startsWith(id))
  if (found.length === 1) return found[0]
  if (found.length === 0) throw new Error(`No card with an id starting "${id}"`)
  throw new Error(`"${id}" fits ${found.length} cards; give more of the id`)
}

function findStretch(spans: Span[], ref: string | undefined): Span {
  const id = ref?.trim() ?? ''
  const mine = spans.filter((span) => span.kind !== 'agent')
  const exact = mine.find((span) => span.id === id)
  if (exact) return exact
  if (id.length < MIN_ID_PREFIX) throw new Error(`No stretch with the id "${id}"`)
  const found = mine.filter((span) => span.id.startsWith(id))
  if (found.length === 1) return found[0]
  if (found.length === 0) throw new Error(`No stretch today with an id starting "${id}"`)
  throw new Error(`"${id}" fits ${found.length} stretches; give more of the id`)
}

function when(span: Span): string {
  return `${clockTime(span.start)}–${span.end === null ? 'now' : clockTime(span.end)}`
}

function stretchLine(span: Span, titles: Map<string, string>): string {
  const on =
    span.kind === 'away'
      ? 'away'
      : span.kind === 'paused'
        ? 'tracking paused'
        : span.kind === 'private'
          ? 'private'
          : span.cardId
            ? `on "${titles.get(span.cardId) ?? span.cardId}"`
            : 'on no task'
  const what = span.kind === 'me' ? `  ${span.label}` : ''
  return `${span.id.slice(0, 8)}  ${when(span).padEnd(11)}  ${on}${what}`
}

function placeOf(name: string | undefined): { column: Column; lane: Lane | null } {
  const place = PLACES[(name ?? '').toLowerCase().replace(/_/g, '-')]
  if (!place) throw new UsageError(`Unknown place: ${name}`)
  return place
}

function linkOf(text: string): string {
  const key = keyFromPaste(text)
  if (!key) throw new UsageError(`Not a link or a ticket key: ${text}`)
  return key
}

function labelOf(name: string): CardLabel {
  const label = CardLabel.safeParse(name)
  if (!label.success) throw new UsageError(`Unknown label: ${name}`)
  return label.data
}

function cardJson(card: Card): Record<string, unknown> {
  return {
    id: card.id,
    title: card.title,
    place: placeName(card.column, card.lane),
    label: card.label,
    isAsk: card.isAsk,
    links: card.links
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function listText(cards: Card[]): string {
  if (cards.length === 0) return 'No cards.\n'
  const order = ['today', ...LANES.map((lane) => `in_progress:${lane}`), 'done']
  const placeKey = (card: Card): string =>
    card.column === 'in_progress' ? `in_progress:${card.lane}` : card.column
  const lines: string[] = []
  for (const key of order) {
    const here = cards.filter((card) => placeKey(card) === key)
    if (here.length === 0) continue
    if (lines.length > 0) lines.push('')
    lines.push(placeName(here[0].column, here[0].lane))
    for (const card of here) {
      const tags = [card.label, card.isAsk ? 'ask' : null].filter(Boolean)
      lines.push(
        `  ${card.id.slice(0, 8)}  ${card.title}${tags.length ? `  [${tags.join(', ')}]` : ''}`
      )
    }
  }
  return `${lines.join('\n')}\n`
}

function cardText(card: Card): string {
  return (
    [
      card.title,
      `  id:    ${card.id}`,
      `  place: ${placeName(card.column, card.lane)}`,
      `  label: ${card.label ?? 'none'}`,
      ...(card.isAsk ? ['  an ask: Claude found it, not yet kept'] : []),
      ...(card.links.length ? ['  links:', ...card.links.map((key) => `    ${key}`)] : [])
    ].join('\n') + '\n'
  )
}
