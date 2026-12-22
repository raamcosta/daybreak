import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ClaudeSession, HerdrPaneInfo } from '@shared/board'
import type { BoardStore } from './store'

/** Checking means a look in every project folder, and snapshots are made often. */
const KEPT_CACHE_MS = 60_000

/**
 * Whether Claude Code still keeps a session's transcript, which `claude
 * --resume` needs. It deletes old ones (after 30 days unless set otherwise).
 */
export function sessionKeeper(
  projectsDir: string,
  now: () => number = Date.now
): (sessionId: string) => boolean {
  const known = new Map<string, { kept: boolean; at: number }>()
  return (sessionId) => {
    const cached = known.get(sessionId)
    if (cached && now() - cached.at < KEPT_CACHE_MS) return cached.kept
    let kept = false
    try {
      kept = readdirSync(projectsDir).some((folder) =>
        existsSync(join(projectsDir, folder, `${sessionId}.jsonl`))
      )
    } catch {
      // No transcripts folder: nothing to resume.
    }
    known.set(sessionId, { kept, at: now() })
    return kept
  }
}

/** Where to open a closed session again, and how to start it. */
export interface ResumePlace {
  /** null: its workspace is gone too, so one is made named `workspaceLabel`. */
  workspaceId: string | null
  workspaceLabel: string
  /** Its tab, when still open: the session goes in a new pane there. null: a new tab. */
  tabId: string | null
  tabName: string
  paneName: string | null
  /** Where it ran: `claude --resume` only finds a session from there. */
  cwd: string
}

/**
 * Where the session last ran in herdr, as near to it as still exists: its
 * tab, else a new tab of that name in its workspace, else a new workspace.
 * null when the board never saw where it ran.
 */
export function resumePlace(
  store: BoardStore,
  sessionId: string,
  open: HerdrPaneInfo[]
): ResumePlace | null {
  const sessionEvent = store.eventsWithField('claude', 'session', 'sessionId', sessionId, 1)[0]
  const session = sessionEvent ? ClaudeSession.safeParse(sessionEvent.payload) : null
  const last = lastPane(store, sessionId)
  const cwd = (session?.success ? session.data.cwd : null) ?? last?.cwd
  if (!last || !cwd) return null
  const title = session?.success ? session.data.title : null
  const workspaceOpen = open.some((pane) => pane.workspaceId === last.workspaceId)
  const tabOpen = open.some((pane) => pane.tabId === last.tabId)
  return {
    workspaceId: workspaceOpen ? last.workspaceId : null,
    workspaceLabel: last.workspaceLabel ?? 'Claude',
    tabId: tabOpen ? last.tabId : null,
    tabName: last.tabLabel ?? last.paneLabel ?? title ?? 'Claude',
    paneName: last.paneLabel?.trim() || null,
    cwd
  }
}

/** The pane the session was last seen in, from the newest herdr event that names it. */
function lastPane(store: BoardStore, sessionId: string): HerdrPaneInfo | null {
  const events = ['agent-status', 'focus']
    .flatMap((kind) => store.eventsWithField('herdr', kind, 'agentSessionId', sessionId, 1))
    .sort((a, b) => b.ts - a.ts)
  for (const event of events) {
    const pane = HerdrPaneInfo.safeParse(event.payload)
    if (pane.success) return pane.data
  }
  return null
}
