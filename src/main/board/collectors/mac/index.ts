import type {
  BoardSettings,
  CollectorStatus,
  MacAppFocus,
  MacHelperStatus,
  MacWindow
} from '@shared/board'
import { ticketKeysIn } from '@shared/board'
import type { CollectorFactory } from '..'
import { brokenPatterns, isIgnored } from '../../ignore'
import type { Collector, CollectorContext } from '../../types'
import { frontmostAppFor, type FrontmostApp } from './frontmost'
import {
  buildDevHelper,
  helperPath,
  spawnHelper,
  type HelperProcess,
  type SpawnHelper
} from './process'
import { HELPER_FLAGS, parseHelperLine, type HelperLine } from './protocol'

export {
  buildDevHelper,
  helperPath,
  spawnHelper,
  type HelperProcess,
  type SpawnHelper
} from './process'
export { parseHelperLine, HELPER_FLAGS, type HelperLine } from './protocol'
export { FrontmostApp, frontmostAppFor } from './frontmost'

/** Waits between restarts after the helper stops on its own; the last one repeats. */
export const RESTART_BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 60_000]
/** A helper that ran this long counts as healthy, so the next crash restarts it quickly again. */
export const STABLE_RUN_MS = 60_000

export const NEEDS_ACCESSIBILITY = 'Allow Accessibility for window titles'

export interface MacCollectorDeps {
  /** The helper program. */
  path: string
  spawn: SpawnHelper
  /** Runs before each start, e.g. to build the dev helper. null when there is nothing to do. */
  prepare: (() => Promise<void>) | null
  /** Where it tells other inputs which app is in front. Unset: it tells no one. */
  frontmost?: FrontmostApp
}

/** The app focus and window title input, fed by the Swift helper. */
export function createMacCollector(deps: MacCollectorDeps): Collector {
  const id = 'mac'
  const label = 'Mac apps'
  let ctx: CollectorContext | null = null
  let running: HelperProcess | null = null
  let preparing = false
  /** Bumped on every start and stop, so callbacks from an old helper are ignored. */
  let generation = 0
  let restartTimer: unknown = null
  let failures = 0
  let startedAt = 0
  let accessibility: boolean | null = null
  let error: string | null = null
  let lastEventAt: number | null = null
  let lastWindow: string | null = null
  let windowTitles = false
  let removeSettingsListener: (() => void) | null = null
  const patterns = new TitlePatterns()

  const changed = (): void => ctx?.statusChanged()

  const emit = (
    kind: string,
    payload: MacAppFocus | MacWindow | MacHelperStatus,
    keys: string[] = []
  ): void => {
    if (!ctx) return
    ctx.emit({ source: 'mac', kind, payload, keys })
    lastEventAt = ctx.clock.now()
  }

  const handleLine = (line: HelperLine): void => {
    if (!ctx) return
    if (error) {
      error = null
      changed()
    }
    switch (line.type) {
      case 'status': {
        const before = accessibility
        accessibility = line.accessibility
        emit('helper-status', { accessibility: line.accessibility })
        if (before !== accessibility) changed()
        return
      }
      case 'app':
        deps.frontmost?.set(line.bundleId)
        emit('app-focus', { bundleId: line.bundleId, name: line.name, pid: line.pid })
        return
      case 'window': {
        const payload = maskWindow(line, ctx.settings(), patterns, ctx)
        deps.frontmost?.setWindow({ bundleId: payload.bundleId, title: payload.title })
        const key = JSON.stringify(payload)
        if (key === lastWindow) return
        lastWindow = key
        emit('window', payload, payload.title ? ticketKeysIn(payload.title) : [])
        return
      }
    }
  }

  const stopHelper = (): void => {
    generation++
    if (restartTimer !== null) ctx?.clock.clearTimeout(restartTimer)
    restartTimer = null
    running?.stop()
    running = null
    preparing = false
    deps.frontmost?.set(null)
    deps.frontmost?.setWindow(null)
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
      if (gen === generation) void launch(false)
    }, wait)
    changed()
  }

  const launch = async (prompt: boolean): Promise<void> => {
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
    windowTitles = own.settings().windowTitles
    const args = windowTitles ? [HELPER_FLAGS.titles, ...(prompt ? [HELPER_FLAGS.prompt] : [])] : []
    accessibility = null
    lastWindow = null
    startedAt = own.clock.now()
    const helper = deps.spawn(deps.path, args)
    running = helper
    helper.onLine((text) => {
      if (gen !== generation) return
      const line = parseHelperLine(text)
      if (line) handleLine(line)
      else if (text.trim())
        own.log.warn(`Ignored a line from the activity helper: ${text.slice(0, 200)}`)
    })
    helper.onErrorLine((text) => {
      if (gen === generation) own.log.warn(`activity helper: ${text}`)
    })
    helper.onExit((reason) => {
      if (gen !== generation) return
      running = null
      deps.frontmost?.set(null)
      deps.frontmost?.setWindow(null)
      scheduleRestart(`The activity helper stopped (${reason})`)
    })
    changed()
  }

  /** Starts the helper again now, with a fresh backoff. */
  const restart = (prompt: boolean): void => {
    stopHelper()
    failures = 0
    error = null
    void launch(prompt)
  }

  return {
    id,
    label,
    mode: 'push',
    start(context) {
      ctx = context
      windowTitles = context.settings().windowTitles
      removeSettingsListener = context.onSettingsChange((settings) => {
        if (settings.windowTitles === windowTitles) return
        windowTitles = settings.windowTitles
        // Turning titles on is the moment to ask for the permission.
        restart(settings.windowTitles)
      })
      failures = 0
      error = null
      void launch(false)
    },
    stop() {
      stopHelper()
      removeSettingsListener?.()
      removeSettingsListener = null
      ctx = null
      accessibility = null
      error = null
    },
    status(): CollectorStatus {
      const base = { id, label, mode: 'push' as const, lastEventAt, lastPollAt: null }
      if (!ctx) return { ...base, state: 'off', message: null }
      if (error && !running) return { ...base, state: 'error', message: error }
      if (preparing || !running) return { ...base, state: 'live', message: 'Starting' }
      if (windowTitles && accessibility === false) {
        return { ...base, state: 'needs-setup', message: NEEDS_ACCESSIBILITY }
      }
      return { ...base, state: 'live', message: null }
    }
  }
}

/**
 * Applies the settings to a window line: no title when titles are off, and for
 * ignored apps and titles, no title and `private`.
 */
export function maskWindow(
  line: Extract<HelperLine, { type: 'window' }>,
  settings: BoardSettings,
  patterns: TitlePatterns,
  ctx: Pick<CollectorContext, 'log'>
): MacWindow {
  const base = { bundleId: line.bundleId, name: line.name }
  if (settings.ignoreApps.includes(line.bundleId)) return { ...base, title: null, private: true }
  const title = settings.windowTitles ? line.title : null
  if (title !== null && patterns.matches(title, settings.ignoreTitlePatterns, ctx)) {
    return { ...base, title: null, private: true }
  }
  return { ...base, title, private: false }
}

/** Matches titles against the ignore patterns, and warns once per change about broken ones. */
export class TitlePatterns {
  private source: string[] = []

  matches(title: string, patterns: string[], ctx: Pick<CollectorContext, 'log'>): boolean {
    if (!sameList(patterns, this.source)) {
      this.source = [...patterns]
      for (const pattern of brokenPatterns(patterns)) {
        ctx.log.warn(`Skipped an ignore pattern that is not a valid regular expression: ${pattern}`)
      }
    }
    return isIgnored(title, patterns)
  }
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

export const macCollector: CollectorFactory = (env) =>
  createMacCollector({
    path: helperPath(env.app),
    spawn: spawnHelper,
    prepare: env.app.isPackaged ? null : () => buildDevHelper(env.app),
    frontmost: frontmostAppFor(env)
  })
