import type { RunRef } from '@shared/pipeline'
import type { TerminalOpenRequest, TerminalOpenResult } from '@shared/terminal'
import { handle, type IpcMainLike } from '../ipc'
import type { StepTerminalTarget } from '../pipeline/pipeline'
import type { Herdr } from './herdr'

export interface TerminalIpcDeps {
  terminal: Herdr
  routinesRoot: string
  stepTarget(ref: RunRef, stepId: string): Promise<StepTerminalTarget>
}

export function registerTerminalIpc(ipcMain: IpcMainLike, deps: TerminalIpcDeps): void {
  handle(ipcMain, 'terminal:open', (request) => openRequest(request, deps))
}

export async function openRequest(
  request: TerminalOpenRequest,
  deps: TerminalIpcDeps
): Promise<TerminalOpenResult> {
  if (request.kind === 'builder') {
    return deps.terminal.openInTerminal({
      workspaceLabel: deps.terminal.defaultWorkspace,
      tabName: 'builder',
      cwd: request.cwd,
      sessionId: request.sessionId,
      firstMessage: 'Read CATALOG.md and continue building routines with me.'
    })
  }
  const target = await deps.stepTarget(request.ref, request.stepId)
  const workspaceLabel = target.herdrWorkspace ?? deps.terminal.defaultWorkspace
  const folder = deps.terminal.workspaceFolders[workspaceLabel]
  return deps.terminal.openInTerminal({
    workspaceLabel,
    tabName: target.tabName,
    // A resumed session must run where it started; a new one starts in the workspace folder.
    cwd: target.cwd ?? folder ?? deps.routinesRoot,
    folder,
    sessionId: target.sessionId,
    firstMessage: target.firstMessage
  })
}
