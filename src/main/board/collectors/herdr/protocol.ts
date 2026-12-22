import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * herdr's socket API (protocol 22, herdr 0.9): one JSON object per line over
 * a Unix socket. A request is `{ id, method, params }`; the answer is
 * `{ id, result }` or `{ id, error }`. `events.subscribe` keeps the
 * connection open and then sends `{ event, data }` lines. A connection takes
 * one subscription only (a second `events.subscribe` closes it).
 *
 * Only the fields the Board reads are listed; the rest are dropped.
 */

/**
 * Where herdr's socket is, the way the CLI finds it: `HERDR_SOCKET_PATH`,
 * else `$XDG_CONFIG_HOME/herdr/herdr.sock`, else `~/.config/herdr/herdr.sock`.
 * Daybreak starts from Finder, so usually the last one.
 */
export function herdrSocketPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (env.HERDR_SOCKET_PATH) return env.HERDR_SOCKET_PATH
  const config = env.XDG_CONFIG_HOME || join(home, '.config')
  return join(config, 'herdr', 'herdr.sock')
}

export const HerdrAgentStatus = z.enum(['idle', 'working', 'blocked', 'done', 'unknown'])
export type HerdrAgentStatus = z.infer<typeof HerdrAgentStatus>

const text = z.string().nullable().optional()

export const WireWorkspace = z.object({
  workspace_id: z.string(),
  label: text,
  active_tab_id: text,
  focused: z.boolean().optional()
})
export type WireWorkspace = z.infer<typeof WireWorkspace>

export const WireTab = z.object({
  tab_id: z.string(),
  workspace_id: z.string(),
  label: text,
  focused: z.boolean().optional()
})
export type WireTab = z.infer<typeof WireTab>

export const WirePane = z.object({
  pane_id: z.string(),
  workspace_id: z.string(),
  tab_id: z.string(),
  focused: z.boolean().optional(),
  cwd: text,
  foreground_cwd: text,
  agent: text,
  agent_status: HerdrAgentStatus.nullable().optional(),
  terminal_title: text,
  /** The name I gave the pane in herdr, if any. */
  label: text,
  agent_session: z.object({ value: z.string() }).nullable().optional()
})
export type WirePane = z.infer<typeof WirePane>

export const WireLayout = z.object({
  tab_id: z.string(),
  focused_pane_id: text
})

export const WireSnapshot = z.object({
  workspaces: z.array(WireWorkspace).default([]),
  tabs: z.array(WireTab).default([]),
  panes: z.array(WirePane).default([]),
  layouts: z.array(WireLayout).default([]),
  focused_workspace_id: text,
  focused_tab_id: text,
  focused_pane_id: text
})
export type WireSnapshot = z.infer<typeof WireSnapshot>

/** The answer to `session.snapshot`. */
export const SnapshotResult = z.object({ snapshot: WireSnapshot })

/** The `data` of the events the Board subscribes to, by `type` (herdr's event name). */
export const WireEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('workspace_created'), workspace: WireWorkspace }),
  z.object({ type: z.literal('workspace_updated'), workspace: WireWorkspace }),
  z.object({
    type: z.literal('workspace_renamed'),
    workspace_id: z.string(),
    label: z.string()
  }),
  z.object({ type: z.literal('workspace_closed'), workspace_id: z.string() }),
  z.object({ type: z.literal('workspace_focused'), workspace_id: z.string() }),
  z.object({ type: z.literal('tab_created'), tab: WireTab }),
  z.object({
    type: z.literal('tab_closed'),
    tab_id: z.string(),
    workspace_id: z.string()
  }),
  z.object({
    type: z.literal('tab_renamed'),
    tab_id: z.string(),
    workspace_id: z.string(),
    label: z.string()
  }),
  z.object({
    type: z.literal('tab_focused'),
    tab_id: z.string(),
    workspace_id: z.string()
  }),
  z.object({ type: z.literal('pane_created'), pane: WirePane }),
  z.object({ type: z.literal('pane_updated'), pane: WirePane }),
  z.object({
    type: z.literal('pane_closed'),
    pane_id: z.string(),
    workspace_id: z.string()
  }),
  z.object({
    type: z.literal('pane_focused'),
    pane_id: z.string(),
    workspace_id: z.string()
  }),
  z.object({
    type: z.literal('pane_moved'),
    previous_pane_id: z.string(),
    pane: WirePane,
    created_tab: WireTab.nullable().optional(),
    created_workspace: WireWorkspace.nullable().optional(),
    closed_tab_id: text,
    closed_workspace_id: text
  }),
  z.object({
    type: z.literal('pane_agent_detected'),
    pane_id: z.string(),
    workspace_id: z.string(),
    agent: text,
    final_status: HerdrAgentStatus.nullable().optional(),
    released: z.boolean().optional()
  }),
  z.object({
    type: z.literal('pane_agent_status_changed'),
    pane_id: z.string(),
    workspace_id: z.string(),
    agent_status: HerdrAgentStatus,
    agent: text,
    title: text
  })
])
export type WireEvent = z.infer<typeof WireEvent>

/** Event types that need no target. `pane.agent_status_changed` needs one per pane. */
export const GLOBAL_SUBSCRIPTIONS = [
  'workspace.created',
  'workspace.updated',
  'workspace.renamed',
  'workspace.closed',
  'workspace.focused',
  'tab.created',
  'tab.closed',
  'tab.renamed',
  'tab.focused',
  'pane.created',
  'pane.updated',
  'pane.closed',
  'pane.focused',
  'pane.moved',
  'pane.agent_detected'
] as const

export type Subscription = { type: string; pane_id?: string }

/** Everything the Board listens to, for the panes it knows. */
export function subscriptionsFor(paneIds: Iterable<string>): Subscription[] {
  return [
    ...GLOBAL_SUBSCRIPTIONS.map((type) => ({ type })),
    ...[...paneIds].map((paneId) => ({ type: 'pane.agent_status_changed', pane_id: paneId }))
  ]
}

const Envelope = z.object({ event: z.string(), data: z.record(z.string(), z.unknown()) })

/**
 * Reads one pushed line as an event, or null for anything else (answers,
 * events the Board doesn't read). The event name is in `data.type`
 * (`pane_focused`); the envelope's `event` is used when `type` is missing,
 * with dots read as underscores (`pane.agent_status_changed`).
 */
export function parseWireEvent(message: unknown): WireEvent | null {
  const envelope = Envelope.safeParse(message)
  if (!envelope.success) return null
  const { event, data } = envelope.data
  const type = typeof data.type === 'string' ? data.type : event.replace(/\./g, '_')
  const parsed = WireEvent.safeParse({ ...data, type })
  return parsed.success ? parsed.data : null
}
