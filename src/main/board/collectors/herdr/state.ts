import type {
  HerdrAgentStatus,
  WireEvent,
  WirePane,
  WireSnapshot,
  WireTab,
  WireWorkspace
} from './protocol'

/** A pane as the Board keeps it, before the repo and branch are added. */
export interface PaneState {
  paneId: string
  workspaceId: string
  tabId: string
  /** `foreground_cwd`, else `cwd`. */
  cwd: string | null
  agent: string | null
  /** null when no agent runs in the pane. */
  agentStatus: HerdrAgentStatus | null
  title: string | null
  label: string | null
  agentSessionId: string | null
}

interface WorkspaceState {
  label: string | null
  activeTabId: string | null
}

interface TabState {
  workspaceId: string
  label: string | null
}

/** What a change means for the Board; the collector turns these into events. */
export type Effect =
  | { kind: 'agent-status'; pane: PaneState; previous: HerdrAgentStatus | null }
  | { kind: 'tab-renamed'; workspaceId: string; tabId: string; label: string }
  | { kind: 'pane-closed'; workspaceId: string; tabId: string; paneId: string }
  /** A pane id the subscription doesn't cover yet. */
  | { kind: 'new-pane'; paneId: string }
  /** The session or name of a pane changed while its status stayed the same. */
  | { kind: 'pane-changed'; paneId: string }

/**
 * herdr's workspaces, tabs, panes and focus, kept from a snapshot and then
 * updated by events. Every method returns what changed, so repeats (the same
 * event twice, or an event the snapshot already holds) change nothing.
 */
export class HerdrState {
  private readonly workspaces = new Map<string, WorkspaceState>()
  private readonly tabs = new Map<string, TabState>()
  private readonly panes = new Map<string, PaneState>()
  /** The focused pane of each tab. */
  private readonly tabFocus = new Map<string, string>()
  private focusedWorkspaceId: string | null = null
  private loaded = false

  /**
   * Replaces everything with a snapshot. After a reconnect it also reports
   * what changed while it was away: agent statuses, renamed tabs, closed panes.
   */
  applySnapshot(snapshot: WireSnapshot): Effect[] {
    const before = this.loaded ? { panes: new Map(this.panes), tabs: new Map(this.tabs) } : null
    this.workspaces.clear()
    this.tabs.clear()
    this.panes.clear()
    this.tabFocus.clear()
    for (const workspace of snapshot.workspaces) this.putWorkspace(workspace)
    for (const tab of snapshot.tabs) this.putTab(tab)
    for (const pane of snapshot.panes) this.panes.set(pane.pane_id, paneFrom(pane))
    for (const layout of snapshot.layouts) {
      if (layout.focused_pane_id) this.tabFocus.set(layout.tab_id, layout.focused_pane_id)
    }
    this.focusedWorkspaceId =
      snapshot.focused_workspace_id ??
      snapshot.workspaces.find((workspace) => workspace.focused)?.workspace_id ??
      null
    if (this.focusedWorkspaceId && snapshot.focused_tab_id) {
      this.setActiveTab(this.focusedWorkspaceId, snapshot.focused_tab_id)
    }
    if (snapshot.focused_tab_id && snapshot.focused_pane_id) {
      this.tabFocus.set(snapshot.focused_tab_id, snapshot.focused_pane_id)
    }
    this.loaded = true
    if (!before) return []

    const effects: Effect[] = []
    for (const [paneId, old] of before.panes) {
      const now = this.panes.get(paneId)
      if (!now) effects.push({ kind: 'pane-closed', ...ids(old) })
      else if (now.agentStatus !== old.agentStatus) {
        effects.push({ kind: 'agent-status', pane: { ...now }, previous: old.agentStatus })
      }
    }
    for (const [tabId, old] of before.tabs) {
      const now = this.tabs.get(tabId)
      if (now?.label && now.label !== old.label) {
        effects.push({ kind: 'tab-renamed', workspaceId: now.workspaceId, tabId, label: now.label })
      }
    }
    return effects
  }

  apply(event: WireEvent): Effect[] {
    switch (event.type) {
      case 'workspace_created':
      case 'workspace_updated':
        this.putWorkspace(event.workspace)
        return []
      case 'workspace_renamed': {
        const workspace = this.workspaces.get(event.workspace_id)
        if (workspace) workspace.label = event.label
        return []
      }
      case 'workspace_closed':
        return this.closeWorkspace(event.workspace_id)
      case 'workspace_focused':
        this.focusedWorkspaceId = event.workspace_id
        return []
      case 'tab_created':
        this.putTab(event.tab)
        return []
      case 'tab_closed':
        return this.closeTab(event.tab_id)
      case 'tab_renamed': {
        const tab = this.tabs.get(event.tab_id)
        if (tab?.label === event.label) return []
        this.tabs.set(event.tab_id, { workspaceId: event.workspace_id, label: event.label })
        return [
          {
            kind: 'tab-renamed',
            workspaceId: event.workspace_id,
            tabId: event.tab_id,
            label: event.label
          }
        ]
      }
      case 'tab_focused':
        this.focusedWorkspaceId = event.workspace_id
        this.setActiveTab(event.workspace_id, event.tab_id)
        return []
      case 'pane_created':
      case 'pane_updated':
        return this.putPane(event.pane)
      case 'pane_closed':
        return this.closePane(event.pane_id)
      case 'pane_focused': {
        const pane = this.panes.get(event.pane_id)
        this.focusedWorkspaceId = event.workspace_id
        if (pane) {
          this.tabFocus.set(pane.tabId, pane.paneId)
          this.setActiveTab(event.workspace_id, pane.tabId)
        }
        return []
      }
      case 'pane_moved': {
        if (event.created_workspace) this.putWorkspace(event.created_workspace)
        if (event.created_tab) this.putTab(event.created_tab)
        // The pane lives on under a new id; the old one is just gone.
        const old = this.panes.get(event.previous_pane_id)
        this.panes.delete(event.previous_pane_id)
        if (old && this.tabFocus.get(old.tabId) === old.paneId) this.tabFocus.delete(old.tabId)
        const effects = this.putPane(event.pane)
        if (event.closed_tab_id) effects.push(...this.closeTab(event.closed_tab_id))
        if (event.closed_workspace_id) {
          effects.push(...this.closeWorkspace(event.closed_workspace_id))
        }
        return effects
      }
      case 'pane_agent_detected': {
        const pane = this.panes.get(event.pane_id)
        if (!pane) return []
        const agent = event.released ? null : (event.agent ?? pane.agent)
        const status = agent ? (event.final_status ?? pane.agentStatus ?? 'unknown') : null
        return this.changePane(pane, { agent, agentStatus: status })
      }
      case 'pane_agent_status_changed': {
        const pane = this.panes.get(event.pane_id)
        if (!pane) return []
        const agent = event.agent ?? pane.agent
        return this.changePane(pane, {
          agent,
          agentStatus: agent ? event.agent_status : null,
          title: event.title ?? pane.title
        })
      }
    }
  }

  /** The pane I'm looking at: the focused pane of the focused workspace's active tab. */
  focusedPane(): PaneState | null {
    const workspaceId = this.focusedWorkspaceId
    if (!workspaceId) return null
    const tabId = this.workspaces.get(workspaceId)?.activeTabId
    if (!tabId) return null
    const paneId = this.tabFocus.get(tabId)
    const pane = paneId ? this.panes.get(paneId) : undefined
    if (pane) return { ...pane }
    const first = [...this.panes.values()].find((each) => each.tabId === tabId)
    return first ? { ...first } : null
  }

  paneIds(): string[] {
    return [...this.panes.keys()]
  }

  panesList(): PaneState[] {
    return [...this.panes.values()].map((pane) => ({ ...pane }))
  }

  workspaceLabel(workspaceId: string): string | null {
    return this.workspaces.get(workspaceId)?.label ?? null
  }

  tabLabel(tabId: string): string | null {
    return this.tabs.get(tabId)?.label ?? null
  }

  private putWorkspace(workspace: WireWorkspace): void {
    const known = this.workspaces.get(workspace.workspace_id)
    this.workspaces.set(workspace.workspace_id, {
      label: workspace.label ?? known?.label ?? null,
      activeTabId: workspace.active_tab_id ?? known?.activeTabId ?? null
    })
    if (workspace.focused) this.focusedWorkspaceId = workspace.workspace_id
  }

  private putTab(tab: WireTab): void {
    this.tabs.set(tab.tab_id, { workspaceId: tab.workspace_id, label: tab.label ?? null })
  }

  private setActiveTab(workspaceId: string, tabId: string): void {
    const workspace = this.workspaces.get(workspaceId)
    if (workspace) workspace.activeTabId = tabId
    else this.workspaces.set(workspaceId, { label: null, activeTabId: tabId })
  }

  private putPane(wire: WirePane): Effect[] {
    const next = paneFrom(wire)
    const known = this.panes.get(next.paneId)
    // herdr's `focused` is the one pane with focus in the whole session.
    if (wire.focused) {
      this.tabFocus.set(next.tabId, next.paneId)
      this.setActiveTab(next.workspaceId, next.tabId)
      this.focusedWorkspaceId = next.workspaceId
    }
    if (!known) {
      this.panes.set(next.paneId, next)
      return [{ kind: 'new-pane', paneId: next.paneId }]
    }
    return this.changePane(known, next)
  }

  private changePane(pane: PaneState, changes: Partial<PaneState>): Effect[] {
    const previous = pane.agentStatus
    Object.assign(pane, changes)
    if (pane.agentStatus === previous) return []
    return [{ kind: 'agent-status', pane: { ...pane }, previous }]
  }

  private closePane(paneId: string): Effect[] {
    const pane = this.panes.get(paneId)
    if (!pane) return []
    this.panes.delete(paneId)
    if (this.tabFocus.get(pane.tabId) === paneId) this.tabFocus.delete(pane.tabId)
    return [{ kind: 'pane-closed', ...ids(pane) }]
  }

  private closeTab(tabId: string): Effect[] {
    const effects = [...this.panes.values()]
      .filter((pane) => pane.tabId === tabId)
      .flatMap((pane) => this.closePane(pane.paneId))
    this.tabs.delete(tabId)
    this.tabFocus.delete(tabId)
    return effects
  }

  private closeWorkspace(workspaceId: string): Effect[] {
    const effects = [...this.tabs.entries()]
      .filter(([, tab]) => tab.workspaceId === workspaceId)
      .flatMap(([tabId]) => this.closeTab(tabId))
    // Panes whose tab was never seen.
    for (const pane of [...this.panes.values()]) {
      if (pane.workspaceId === workspaceId) effects.push(...this.closePane(pane.paneId))
    }
    this.workspaces.delete(workspaceId)
    if (this.focusedWorkspaceId === workspaceId) this.focusedWorkspaceId = null
    return effects
  }
}

function paneFrom(wire: WirePane): PaneState {
  const agent = wire.agent ?? null
  return {
    paneId: wire.pane_id,
    workspaceId: wire.workspace_id,
    tabId: wire.tab_id,
    cwd: wire.foreground_cwd ?? wire.cwd ?? null,
    agent,
    agentStatus: agent ? (wire.agent_status ?? 'unknown') : null,
    title: wire.terminal_title ?? null,
    label: wire.label ?? null,
    agentSessionId: wire.agent_session?.value ?? null
  }
}

function ids(pane: PaneState): { workspaceId: string; tabId: string; paneId: string } {
  return { workspaceId: pane.workspaceId, tabId: pane.tabId, paneId: pane.paneId }
}
