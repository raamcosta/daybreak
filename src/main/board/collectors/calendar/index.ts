import type { BoardSettings, CalendarAgenda, CalendarEvent, CollectorStatus } from '@shared/board'
import type { CollectorFactory } from '..'
import { agendaKeys, countsAsMeeting } from '../../agenda'
import { isIgnored } from '../../ignore'
import type { Collector, CollectorContext } from '../../types'
import {
  RESTART_BACKOFF_MS,
  STABLE_RUN_MS,
  buildDevHelper,
  helperPath,
  spawnHelper,
  type HelperProcess,
  type SpawnHelper
} from '../mac'
import {
  CALENDAR_FLAG,
  parseCalendarLine,
  type CalendarAccess,
  type CalendarLine
} from './protocol'

export { CALENDAR_FLAG, parseCalendarLine, type CalendarLine } from './protocol'

/** The `from` of agendas read through EventKit: the accounts in the Calendar app. */
export const EVENTKIT_SOURCE = 'eventkit'

export const ASKING_ACCESS = 'Waiting for calendar access: answer the macOS prompt'
export const NEEDS_ACCESS =
  'Allow Daybreak full access in System Settings → Privacy & Security → Calendars'
export const NO_CALENDARS = 'No calendars yet: add your account in the Calendar app'

export interface CalendarCollectorDeps {
  /** The helper program. */
  path: string
  spawn: SpawnHelper
  /** Runs before each start, e.g. to build the dev helper. null when there is nothing to do. */
  prepare: (() => Promise<void>) | null
}

/**
 * Today's calendar events, read only, through the Swift helper's calendar
 * mode (EventKit). It runs as a process of its own, apart from the Mac apps
 * input, so a slow or failing calendar never stops app tracking.
 */
export function createCalendarCollector(deps: CalendarCollectorDeps): Collector {
  const id = 'calendar'
  const label = 'Calendar'
  let ctx: CollectorContext | null = null
  let running: HelperProcess | null = null
  let preparing = false
  /** Bumped on every start and stop, so callbacks from an old helper are ignored. */
  let generation = 0
  let restartTimer: unknown = null
  let failures = 0
  let startedAt = 0
  let access: CalendarAccess | null = null
  let latest: Extract<CalendarLine, { type: 'agenda' }> | null = null
  let lastSent: string | null = null
  let error: string | null = null
  let lastEventAt: number | null = null
  let removeSettingsListener: (() => void) | null = null

  const changed = (): void => ctx?.statusChanged()

  /** Emits today's agenda when it differs from the last one sent. */
  const send = (): void => {
    if (!ctx || !latest) return
    const agenda = agendaPayload(latest, EVENTKIT_SOURCE, ctx.settings())
    const text = JSON.stringify(agenda)
    if (text === lastSent) return
    lastSent = text
    ctx.emit({ source: 'calendar', kind: 'agenda', payload: agenda, keys: agendaKeys(agenda) })
    lastEventAt = ctx.clock.now()
  }

  const handleLine = (line: CalendarLine): void => {
    if (error) {
      error = null
      changed()
    }
    if (line.type === 'calendar-access') {
      if (access !== line.access) {
        access = line.access
        changed()
      }
      return
    }
    const before = latest
    latest = line
    if (
      before?.calendars !== line.calendars ||
      meetingCount(before.events) !== meetingCount(line.events)
    )
      changed()
    send()
  }

  const stopHelper = (): void => {
    generation++
    if (restartTimer !== null) ctx?.clock.clearTimeout(restartTimer)
    restartTimer = null
    running?.stop()
    running = null
    preparing = false
  }

  const scheduleRestart = (reason: string): void => {
    const own = ctx
    if (!own) return
    if (own.clock.now() - startedAt >= STABLE_RUN_MS) failures = 0
    const wait = RESTART_BACKOFF_MS[Math.min(failures, RESTART_BACKOFF_MS.length - 1)]
    failures++
    error = `${reason}. Restarting in ${Math.round(wait / 1000)} s.`
    own.log.warn(error)
    const gen = generation
    restartTimer = own.clock.setTimeout(() => {
      restartTimer = null
      if (gen === generation) void launch()
    }, wait)
    changed()
  }

  const launch = async (): Promise<void> => {
    const own = ctx
    if (!own) return
    const gen = ++generation
    startedAt = own.clock.now()
    if (deps.prepare) {
      preparing = true
      changed()
      try {
        await deps.prepare()
      } catch (cause) {
        if (gen !== generation) return
        preparing = false
        scheduleRestart(cause instanceof Error ? cause.message : String(cause))
        return
      }
      if (gen !== generation) return
      preparing = false
    }
    access = null
    startedAt = own.clock.now()
    const helper = deps.spawn(deps.path, [CALENDAR_FLAG])
    running = helper
    helper.onLine((text) => {
      if (gen !== generation) return
      const line = parseCalendarLine(text)
      if (line) handleLine(line)
      else if (text.trim())
        own.log.warn(`Ignored a line from the calendar helper: ${text.slice(0, 200)}`)
    })
    helper.onErrorLine((text) => {
      if (gen === generation) own.log.warn(`calendar helper: ${text}`)
    })
    helper.onExit((reason) => {
      if (gen !== generation) return
      running = null
      scheduleRestart(`The calendar helper stopped (${reason})`)
    })
    changed()
  }

  return {
    id,
    label,
    mode: 'push',
    start(context) {
      ctx = context
      // The ignore patterns decide which titles are private.
      removeSettingsListener = context.onSettingsChange(() => send())
      failures = 0
      error = null
      void launch()
    },
    stop() {
      stopHelper()
      removeSettingsListener?.()
      removeSettingsListener = null
      ctx = null
      access = null
      latest = null
      lastSent = null
      error = null
    },
    status(): CollectorStatus {
      const base = { id, label, mode: 'push' as const, lastEventAt, lastPollAt: null }
      if (!ctx) return { ...base, state: 'off', message: null }
      if (error && !running) return { ...base, state: 'error', message: error }
      if (preparing || !running || access === null) {
        return { ...base, state: 'live', message: 'Starting' }
      }
      if (access === 'not-determined') {
        return { ...base, state: 'needs-setup', message: ASKING_ACCESS }
      }
      if (access !== 'granted') return { ...base, state: 'needs-setup', message: NEEDS_ACCESS }
      if (latest?.calendars === 0) return { ...base, state: 'needs-setup', message: NO_CALENDARS }
      const meetings = latest ? meetingCount(latest.events) : null
      return {
        ...base,
        state: 'live',
        message: meetings === null ? null : `${meetings} meeting${meetings === 1 ? '' : 's'} today`
      }
    }
  }
}

/**
 * An agenda as the Board stores it, whatever read it: titles that match an
 * ignore pattern are private, so only their time is kept.
 */
export function agendaPayload(
  line: { day: string; calendars: number; events: Omit<CalendarEvent, 'private'>[] },
  from: string,
  settings: BoardSettings
): CalendarAgenda {
  return {
    day: line.day,
    from,
    calendars: line.calendars,
    events: line.events.map((event) =>
      isIgnored(event.title, settings.ignoreTitlePatterns)
        ? { ...event, title: '', organizer: null, private: true }
        : { ...event, private: false }
    )
  }
}

function meetingCount(events: Omit<CalendarEvent, 'private'>[]): number {
  return events.filter((event) => countsAsMeeting({ ...event, private: false })).length
}

export const calendarCollector: CollectorFactory = (env) =>
  createCalendarCollector({
    path: helperPath(env.app),
    spawn: spawnHelper,
    prepare: env.app.isPackaged ? null : () => buildDevHelper(env.app.appPath)
  })
