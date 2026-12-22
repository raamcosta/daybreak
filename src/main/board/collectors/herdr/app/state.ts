import type { HerdrAgentStatus } from '../protocol'
import type { Effect, PaneState } from '../state'
import type { AppFocus, AppLayout, AppStatus, CoreLine, CoreTerminal } from './protocol'

/** What `hc events` says about one terminal. */
interface TerminalFacts {
  status: AppStatus | null
  title: string | null
  /** Where its program runs now. */
  foregroundCwd: string | null
  /** Where it started. */
  cwd: string | null
  labels: Record<string, string>
  /** Its program finished or the terminal was removed: its pane is gone for the Board. */
  ended: boolean
}

interface SpaceState {
  name: string | null
  folder: string | null
}

interface TabState {
  spaceId: string
  name: string | null
}

/** A pane as `herdr-app ls` lists it. */
interface PaneSlot {
  paneId: string
  terminal: string
  spaceId: string
  tabId: string
  name: string | null
  status: AppStatus
}

/** The label that holds a pane's name. Unlike the `claude.*` labels it holds whatever runs. */
const PANE_NAME = 'herdr.pane_name'

/** The status app of Claude Code; its `claude.*` labels only hold while it runs. */
const CLAUDE_CODE = 'claude-code'
/** A Claude stopped to save memory, which comes back in the same pane. */
const CLAUDE_PARKED = 'claude-parked'
/** Marks a parked pane's name; the name is the work's without it. */
const SLEEP_SIGN = '💤'

/**
 * The Herdr app's spaces, tabs, panes and focus. The layout comes from
 * `herdr-app ls`, each terminal's facts from `hc events`, and the focus from
 * `herdr-app status`. Every change returns what it means for the Board,
 * found by comparing the panes before and after, so a repeat changes nothing.
 * Nothing is reported until both the layout and the terminals are known.
 */
export class HerdrAppState {
  private spaces = new Map<string, SpaceState>()
  private tabs = new Map<string, TabState>()
  private slots = new Map<string, PaneSlot>()
  private terminals = new Map<string, TerminalFacts>()
  private focus: { spaceId: string | null; tabId: string | null; paneId: string | null } | null =
    null
  private hasLayout = false
  private hasTerminals = false

  /** Replaces the spaces, tabs and panes with what `herdr-app ls` printed. */
  applyLayout(layout: AppLayout): Effect[] {
    return this.tracked(() => {
      this.spaces = new Map()
      this.tabs = new Map()
      this.slots = new Map()
      for (const space of layout.spaces) {
        this.spaces.set(space.id, { name: space.name ?? null, folder: space.folder ?? null })
        for (const tab of space.tabs) {
          this.tabs.set(tab.id, { spaceId: space.id, name: tab.name ?? null })
          for (const each of tab.terminals) {
            this.slots.set(each.pane, {
              paneId: each.pane,
              terminal: each.terminal,
              spaceId: space.id,
              tabId: tab.id,
              name: each.name ?? null,
              status: { app: each.app ?? null, state: each.status ?? null }
            })
          }
        }
      }
      this.hasLayout = true
    })
  }

  /** Replaces every terminal's facts with a snapshot from `hc events`. */
  applySnapshot(terminals: CoreTerminal[]): Effect[] {
    return this.tracked(() => {
      this.terminals = new Map(terminals.map((each) => [each.address, factsFrom(each)]))
      this.hasTerminals = true
    })
  }

  /** Applies one change from `hc events`. */
  apply(line: Exclude<CoreLine, { kind: 'snapshot' } | { kind: 'doc' }>): Effect[] {
    return this.tracked(() => {
      if (line.kind === 'created') {
        this.terminals.set(line.terminal.address, factsFrom(line.terminal))
        return
      }
      const facts = this.factsOf(line.terminal)
      switch (line.kind) {
        case 'status':
          facts.status = line.status
          return
        case 'title':
          facts.title = line.title
          return
        case 'foreground':
          facts.foregroundCwd = line.cwd
          return
        case 'labels':
          facts.labels = { ...line.labels }
          return
        case 'ended':
          facts.ended = true
          return
      }
    })
  }

  /** Takes the focus from `herdr-app status`. */
  setFocus(focus: AppFocus): void {
    this.focus = {
      spaceId: focus.space ?? null,
      tabId: focus.tab ?? null,
      paneId: focus.focused_pane ?? null
    }
  }

  /** Whether the focus names a pane the layout doesn't have yet. */
  focusIsUnknown(): boolean {
    const paneId = this.focus?.paneId
    return !!paneId && !this.slots.has(paneId)
  }

  /** The pane I'm looking at: the focused pane, else the first pane of the focused tab. */
  focusedPane(): PaneState | null {
    if (!this.focus) return null
    const views = this.views()
    const { paneId, tabId } = this.focus
    const pane = paneId ? views.get(paneId) : undefined
    if (pane) return pane
    return [...views.values()].find((each) => each.tabId === tabId) ?? null
  }

  panesList(): PaneState[] {
    return [...this.views().values()]
  }

  workspaceLabel(spaceId: string): string | null {
    return this.spaces.get(spaceId)?.name ?? null
  }

  tabLabel(tabId: string): string | null {
    return this.tabs.get(tabId)?.name ?? null
  }

  private factsOf(address: string): TerminalFacts {
    let facts = this.terminals.get(address)
    if (!facts) {
      facts = {
        status: null,
        title: null,
        foregroundCwd: null,
        cwd: null,
        labels: {},
        ended: false
      }
      this.terminals.set(address, facts)
    }
    return facts
  }

  /** Runs a change and reports what it changed for the Board. */
  private tracked(change: () => void): Effect[] {
    const before = this.loaded() ? { panes: this.views(), tabs: this.tabNames() } : null
    change()
    if (!before || !this.loaded()) return []
    const panes = this.views()
    const effects: Effect[] = []
    for (const [paneId, old] of before.panes) {
      const now = panes.get(paneId)
      if (!now) {
        effects.push({
          kind: 'pane-closed',
          workspaceId: old.workspaceId,
          tabId: old.tabId,
          paneId
        })
      } else if (now.agentStatus !== old.agentStatus) {
        effects.push({ kind: 'agent-status', pane: now, previous: old.agentStatus })
      } else if (now.agentSessionId !== old.agentSessionId || now.label !== old.label) {
        // Labels often land just after the status they go with, and nothing else would tell.
        effects.push({ kind: 'pane-changed', paneId })
      }
    }
    for (const [tabId, old] of before.tabs) {
      const now = this.tabs.get(tabId)
      if (now?.name && now.name !== old) {
        effects.push({ kind: 'tab-renamed', workspaceId: now.spaceId, tabId, label: now.name })
      }
    }
    for (const paneId of panes.keys()) {
      if (!before.panes.has(paneId)) effects.push({ kind: 'new-pane', paneId })
    }
    return effects
  }

  private loaded(): boolean {
    return this.hasLayout && this.hasTerminals
  }

  private tabNames(): Map<string, string | null> {
    return new Map([...this.tabs].map(([tabId, tab]) => [tabId, tab.name]))
  }

  /** Every open pane, as the Board sees it. */
  private views(): Map<string, PaneState> {
    const views = new Map<string, PaneState>()
    for (const slot of this.slots.values()) {
      const facts = this.terminals.get(slot.terminal)
      if (facts?.ended) continue
      views.set(slot.paneId, this.viewOf(slot, facts))
    }
    return views
  }

  private viewOf(slot: PaneSlot, facts: TerminalFacts | undefined): PaneState {
    // The stream is newer than the last `ls`, so its status wins.
    const status = facts ? facts.status : slot.status
    const app = status?.app ?? null
    const agent = agentOf(app)
    // The labels stay after Claude Code exits, so they only count while it runs, or while
    // it is parked: the pane still holds that session, and opening it must find this pane.
    const claude = app === CLAUDE_CODE || app === CLAUDE_PARKED ? (facts?.labels ?? {}) : {}
    return {
      paneId: slot.paneId,
      workspaceId: slot.spaceId,
      tabId: slot.tabId,
      cwd:
        facts?.foregroundCwd ??
        claude['claude.cwd'] ??
        facts?.cwd ??
        this.spaces.get(slot.spaceId)?.folder ??
        null,
      agent,
      agentStatus: agent ? statusOf(status?.state ?? null) : null,
      title: facts?.title ?? null,
      // The app's pane names reach terminals as a label; `ls` has no name for most panes.
      label: paneName(facts?.labels[PANE_NAME] ?? null) ?? paneName(slot.name),
      agentSessionId: claude['claude.session'] ?? null
    }
  }
}

function factsFrom(terminal: CoreTerminal): TerminalFacts {
  return {
    status: terminal.status ?? null,
    title: terminal.title ?? null,
    foregroundCwd: terminal.foreground?.cwd ?? null,
    cwd: terminal.cwd ?? null,
    labels: { ...terminal.labels },
    ended: terminal.state === 'finished'
  }
}

function paneName(name: string | null): string | null {
  const plain = name
    ?.trim()
    .replace(new RegExp(`^${SLEEP_SIGN}\\s*`, 'u'), '')
    .trim()
  return plain || null
}

/** The agent names the Board knows, by the app a status comes from. */
const AGENTS: Record<string, string> = { [CLAUDE_CODE]: 'claude' }

function agentOf(app: string | null): string | null {
  return app ? (AGENTS[app] ?? null) : null
}

const STATUSES: readonly string[] = ['idle', 'working', 'blocked', 'done']

function statusOf(state: string | null): HerdrAgentStatus {
  return state && STATUSES.includes(state) ? (state as HerdrAgentStatus) : 'unknown'
}
