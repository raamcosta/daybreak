import { linkKey, ticketKeysIn, type HerdrPaneInfo } from '@shared/board'
import { findRepoRoot, readBranch, type RepoRegistry } from '../git'
import type { SessionRegistry } from '../claude/registry'
import type { PaneState } from './state'

/**
 * Turns a pane into what the `herdr/*` events carry: its repo and branch, and
 * the labels it is shown with. Both herdr inputs use it, so they send the same.
 * It also tells the git input about each repo and the Claude sessions input
 * about each session it sees.
 */
export class PaneInfoMaker {
  private readonly repoOf = new Map<string, Promise<string | null>>()

  constructor(
    private readonly repos: RepoRegistry,
    private readonly sessions?: SessionRegistry
  ) {}

  /** Forgets the repo of each folder, e.g. after a reconnect, when folders may have moved. */
  clear(): void {
    this.repoOf.clear()
  }

  async info(
    pane: PaneState,
    labels: { workspaceLabel: string | null; tabLabel: string | null }
  ): Promise<HerdrPaneInfo> {
    const repoPath = await this.repoFor(pane.cwd)
    const branch = repoPath ? await readBranch(repoPath) : null
    if (pane.agentSessionId) this.sessions?.add(pane.agentSessionId)
    return {
      workspaceId: pane.workspaceId,
      workspaceLabel: labels.workspaceLabel,
      tabId: pane.tabId,
      tabLabel: labels.tabLabel,
      paneId: pane.paneId,
      paneLabel: pane.label,
      cwd: pane.cwd,
      repoPath,
      branch,
      agent: pane.agent,
      agentStatus: pane.agentStatus,
      title: pane.title,
      agentSessionId: pane.agentSessionId
    }
  }

  /** The repo of a folder, looked up once per folder (until `clear`). */
  private async repoFor(cwd: string | null): Promise<string | null> {
    if (!cwd) return null
    let found = this.repoOf.get(cwd)
    if (!found) {
      found = findRepoRoot(cwd).catch(() => null)
      this.repoOf.set(cwd, found)
    }
    const repoPath = await found
    if (repoPath) this.repos.add(repoPath)
    return repoPath
  }
}

export function paneKeys(info: HerdrPaneInfo): string[] {
  const keys = [linkKey.herdrPane(info.paneId)]
  if (info.repoPath && info.branch) keys.push(linkKey.branch(info.repoPath, info.branch))
  keys.push(
    ...ticketKeysIn(info.tabLabel ?? ''),
    ...ticketKeysIn(info.paneLabel ?? ''),
    ...ticketKeysIn(info.title ?? '')
  )
  return keys
}
