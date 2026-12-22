import { z } from 'zod'

/*
 * What the Herdr desktop app's two CLIs print. Only the fields the Board uses
 * are checked; anything else may come and go. Strings that may be missing in
 * one version and null in another are read as null.
 */

const text = z.string().nullable().optional()
const labelMap = z.record(z.string(), z.string())

/** A terminal's status, as the program in it reports it. */
export const AppStatus = z.object({ app: text, state: text })
export type AppStatus = z.infer<typeof AppStatus>

const Foreground = z.object({ cwd: text })

/** One terminal in `hc events`: a line of its snapshot, or a `created` event. */
export const CoreTerminal = z.object({
  address: z.string(),
  state: text,
  cwd: text,
  title: text,
  status: AppStatus.nullable().optional(),
  foreground: Foreground.nullable().optional(),
  labels: labelMap.optional()
})
export type CoreTerminal = z.infer<typeof CoreTerminal>

const Snapshot = z.object({ terminals: z.array(CoreTerminal) })

const EventParams = z.object({
  type: z.string(),
  terminal: z.string().nullable().optional(),
  data: z.unknown().optional()
})

/** A line of `hc events` the Board cares about. */
export type CoreLine =
  | { kind: 'snapshot'; terminals: CoreTerminal[] }
  | { kind: 'status'; terminal: string; status: AppStatus | null }
  | { kind: 'title'; terminal: string; title: string | null }
  | { kind: 'foreground'; terminal: string; cwd: string | null }
  | { kind: 'labels'; terminal: string; labels: Record<string, string> }
  | { kind: 'created'; terminal: CoreTerminal }
  /** The terminal's program ended, or the terminal is gone. */
  | { kind: 'ended'; terminal: string }
  /** A document changed; `herdr-app` holds the spaces and tabs. */
  | { kind: 'doc'; name: string | null }

/** The document the app keeps its spaces and tabs in. */
export const APP_DOC = 'herdr-app'

/**
 * Reads one line of `hc events`. null for lines the Board doesn't use
 * (heartbeats, sizes, turns) and for lines it can't read.
 */
export function parseCoreLine(line: string): CoreLine | null {
  const json = parseJson(line)
  if (!isObject(json)) return null
  // The first line is a bare snapshot; one that falls behind gets a fresh one.
  for (const candidate of [json, json.params, json.result]) {
    const snapshot = Snapshot.safeParse(candidate)
    if (snapshot.success) return { kind: 'snapshot', terminals: snapshot.data.terminals }
  }
  if (json.method !== 'event') return null
  const params = EventParams.safeParse(json.params)
  if (!params.success) return null
  const { type, terminal, data } = params.data
  if (type === 'doc') return { kind: 'doc', name: stringField(data, 'name') }
  if (type === 'created') {
    const made = CoreTerminal.safeParse(isObject(data) && 'terminal' in data ? data.terminal : data)
    return made.success ? { kind: 'created', terminal: made.data } : null
  }
  if (!terminal) return null
  switch (type) {
    case 'status': {
      const value = isObject(data) && 'status' in data ? data.status : data
      if (value === null || value === undefined) return { kind: 'status', terminal, status: null }
      const status = AppStatus.safeParse(value)
      return status.success ? { kind: 'status', terminal, status: status.data } : null
    }
    case 'title':
      return {
        kind: 'title',
        terminal,
        title: typeof data === 'string' ? data : stringField(data, 'title')
      }
    case 'foreground': {
      const value = isObject(data) && 'foreground' in data ? data.foreground : data
      return { kind: 'foreground', terminal, cwd: stringField(value, 'cwd') }
    }
    case 'labels': {
      const labels = labelMap.safeParse(isObject(data) && 'labels' in data ? data.labels : data)
      return labels.success ? { kind: 'labels', terminal, labels: labels.data } : null
    }
    case 'finished':
    case 'removed':
      return { kind: 'ended', terminal }
    default:
      return null
  }
}

const LsTerminal = z.object({
  terminal: z.string(),
  pane: z.string(),
  status: text,
  app: text,
  name: text
})

const LsTab = z.object({
  id: z.string(),
  name: text,
  active: z.boolean().optional(),
  terminals: z.array(LsTerminal)
})

const LsSpace = z.object({
  id: z.string(),
  name: text,
  folder: text,
  active: z.boolean().optional(),
  tabs: z.array(LsTab)
})

/** `herdr-app ls`: the spaces, their tabs and each tab's panes (one terminal each). */
export const AppLayout = z.object({ spaces: z.array(LsSpace) })
export type AppLayout = z.infer<typeof AppLayout>

/** `herdr-app status`: where the window's focus is. */
export const AppFocus = z.object({
  space: text,
  tab: text,
  focused_pane: text
})
export type AppFocus = z.infer<typeof AppFocus>

/** Throws when the output isn't the expected JSON. */
export function parseLayout(output: string): AppLayout {
  return AppLayout.parse(JSON.parse(output))
}

/** Throws when the output isn't the expected JSON. */
export function parseFocus(output: string): AppFocus {
  return AppFocus.parse(JSON.parse(output))
}

function parseJson(line: string): unknown {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(value: unknown, key: string): string | null {
  if (!isObject(value)) return null
  const field = value[key]
  return typeof field === 'string' ? field : null
}
