import {
  T3_ID_PREFIX,
  type BoardEvent,
  type BoardInspect,
  type BoardInspectUpdate,
  type EventSource
} from '@shared/board'

/** The window keeps at most this many events and trail entries; older ones drop off. */
export const KEEP = 2000
/** How many the window loads when it opens. */
export const FIRST_LOAD = 500

export type InspectState = BoardInspect

/** Adds an update to what the window has, newest last, keeping the last `KEEP`. */
export function merge(state: InspectState, update: BoardInspectUpdate): InspectState {
  const seen = new Set(state.events.map((event) => event.id))
  const events = [...state.events, ...update.events.filter((event) => !seen.has(event.id))]
  const trail = [...state.trail, ...update.trail]
  return {
    events: events.slice(-KEEP),
    trail: trail.slice(-KEEP),
    thinking: update.thinking,
    reasoner: update.reasoner
  }
}

/**
 * Which input an event came from. T3 Code sends herdr's events, so the Board
 * treats its threads like panes; here they get their own name.
 */
export type EventInput = EventSource | 't3'

export function inputOf(event: BoardEvent): EventInput {
  if (event.source !== 'herdr') return event.source
  const payload = event.payload as { paneId?: unknown; host?: unknown } | null
  const t3 =
    payload?.host === 't3' ||
    (typeof payload?.paneId === 'string' && payload.paneId.startsWith(T3_ID_PREFIX))
  return t3 ? 't3' : 'herdr'
}

export const SOURCE_NAMES: Record<EventInput, string> = {
  mac: 'Mac',
  herdr: 'herdr',
  t3: 'T3 Code',
  git: 'Git',
  chrome: 'Chrome',
  github: 'GitHub',
  slack: 'Slack',
  jira: 'Jira',
  ide: 'IDE',
  journal: 'Journal',
  claude: 'Claude',
  calendar: 'Calendar',
  power: 'Away / back',
  you: 'You'
}

/** How many events each input has, in the order they first appear. */
export function sourceCounts(events: BoardEvent[]): { source: EventInput; count: number }[] {
  const counts = new Map<EventInput, number>()
  for (const event of events) {
    const input = inputOf(event)
    counts.set(input, (counts.get(input) ?? 0) + 1)
  }
  return [...counts].map(([source, count]) => ({ source, count }))
}

/** Events from the chosen sources (all when none are chosen) that contain `search`, newest first. */
export function visibleEvents(
  events: BoardEvent[],
  sources: ReadonlySet<EventInput>,
  search: string
): BoardEvent[] {
  const needle = search.trim().toLowerCase()
  return events
    .filter((event) => sources.size === 0 || sources.has(inputOf(event)))
    .filter((event) => !needle || searchText(event).includes(needle))
    .reverse()
}

function searchText(event: BoardEvent): string {
  return [
    event.source,
    event.kind,
    summarize(event),
    event.keys.join(' '),
    JSON.stringify(event.payload)
  ]
    .join(' ')
    .toLowerCase()
}

type Payload = Record<string, unknown>

function text(payload: Payload, key: string): string | null {
  const value = payload[key]
  return typeof value === 'string' && value !== '' ? value : null
}

function hostOf(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function cut(value: string, length = 120): string {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value
}

/** One line that says what the event is about, from what its input reported. */
export function summarize(event: BoardEvent): string {
  const payload: Payload =
    event.payload && typeof event.payload === 'object' ? (event.payload as Payload) : {}
  const key = `${event.source}:${event.kind}`
  switch (key) {
    case 'mac:app-focus':
      return text(payload, 'name') ?? text(payload, 'bundleId') ?? 'An app'
    case 'mac:window': {
      if (payload['private'] === true) return `${text(payload, 'name') ?? 'An app'}: private window`
      const title = text(payload, 'title')
      return `${text(payload, 'name') ?? 'An app'}: ${title ? cut(title) : 'no title'}`
    }
    case 'mac:helper-status':
      return payload['accessibility'] === true
        ? 'Window titles allowed (Accessibility)'
        : 'Window titles not allowed (Accessibility)'
    case 'herdr:focus':
    case 'herdr:agent-status': {
      const where = [
        text(payload, 'workspaceLabel'),
        text(payload, 'tabLabel'),
        text(payload, 'paneId')
      ]
        .filter(Boolean)
        .join(' › ')
      const status = text(payload, 'agentStatus')
      const previous = text(payload, 'previous')
      if (event.kind === 'agent-status') {
        return `${where}: ${text(payload, 'agent') ?? 'agent'} ${previous ? `${previous} → ` : ''}${status ?? '?'}`
      }
      const branch = text(payload, 'branch')
      return [where, branch && `on ${branch}`, status && `agent ${status}`]
        .filter(Boolean)
        .join(' · ')
    }
    case 'herdr:tab-renamed':
      return `Tab renamed to "${text(payload, 'label') ?? ''}"`
    case 'herdr:pane-closed':
      return `Pane ${text(payload, 'paneId') ?? ''} closed`
    case 'herdr:panes': {
      const panes = Array.isArray(payload['panes']) ? payload['panes'].length : 0
      return `${panes} panes open`
    }
    case 'git:branch': {
      const previous = text(payload, 'previous')
      return `${text(payload, 'repoName') ?? 'repo'}: ${previous ? `${previous} → ` : ''}${text(payload, 'branch') ?? '?'}`
    }
    case 'chrome:tab': {
      const title = text(payload, 'title')
      const host = hostOf(text(payload, 'url'))
      return title ? `${cut(title, 90)} · ${host ?? ''}` : `Private tab · ${host ?? ''}`
    }
    case 'github:pr': {
      const number = payload['number']
      const state = [
        text(payload, 'state'),
        payload['draft'] === true ? 'draft' : null,
        text(payload, 'ci') && `CI ${text(payload, 'ci')}`
      ]
        .filter(Boolean)
        .join(', ')
      return `#${String(number ?? '?')} ${cut(text(payload, 'title') ?? '', 90)} · ${state}`
    }
    case 'slack:message': {
      const channel = text(payload, 'channelName')
      return `${channel ? `#${channel}` : 'DM'} · ${text(payload, 'author') ?? '?'}: ${cut(text(payload, 'text') ?? '', 100)}`
    }
    case 'jira:issue':
      return `${text(payload, 'key') ?? '?'} ${cut(text(payload, 'summary') ?? '', 90)} · ${text(payload, 'status') ?? ''}`
    case 'journal:goals': {
      const goals = Array.isArray(payload['goals']) ? payload['goals'].length : 0
      return `${goals} goal${goals === 1 ? '' : 's'} in today's note`
    }
    case 'claude:session': {
      const prompts = Array.isArray(payload['prompts']) ? (payload['prompts'] as unknown[]) : []
      const last = prompts.at(-1)
      const title = text(payload, 'title')
      return (
        [title, typeof last === 'string' ? `"${cut(last, 90)}"` : null]
          .filter(Boolean)
          .join(' · ') || 'Session read'
      )
    }
    case 'calendar:agenda': {
      const events = Array.isArray(payload['events']) ? payload['events'].length : 0
      return `${events} event${events === 1 ? '' : 's'} on today's calendars`
    }
    default:
      if (event.source === 'power') {
        const meeting = payload['meeting']
        const title =
          meeting && typeof meeting === 'object' ? text(meeting as Payload, 'title') : null
        const reason = text(payload, 'reason') ?? event.kind
        return title ? `${reason}: ${cut(title, 90)}` : reason
      }
      return cut(JSON.stringify(event.payload), 140)
  }
}
