import { toast } from 'sonner'
import type { OpenTarget } from '@shared/model'
import type { RunRef } from '@shared/pipeline'
import type { TerminalOpenRequest } from '@shared/terminal'
import { errorMessage } from './errors'

/** Opens a link from an item: URLs in the browser, files with their app, sessions in the terminal. */
export function openTarget(target: OpenTarget): void {
  switch (target.kind) {
    case 'url':
      void report(window.daybreak.invoke('shell:openExternal', target.url), 'Could not open link')
      return
    case 'file':
      void report(window.daybreak.invoke('shell:openPath', target.path), 'Could not open file')
      return
    case 'claude-session':
      openInTerminal({ kind: 'builder', cwd: target.cwd, sessionId: target.sessionId })
  }
}

export function openInTerminal(request: TerminalOpenRequest): void {
  void report(window.daybreak.invoke('terminal:open', request), 'Could not open the terminal')
}

/** Shows the herdr tab where an interactive step goes on. */
/** Resumes the step's Claude session in its herdr tab, or starts one that knows the step's files. */
export function openStepInTerminal(ref: RunRef, stepId: string): void {
  void report(
    window.daybreak.invoke('terminal:open', { kind: 'step', ref, stepId }),
    'Could not open the terminal'
  )
}

export function focusStepTab(ref: RunRef, stepId: string): void {
  void report(
    window.daybreak.invoke('pipeline:focusStep', { ref, stepId }),
    'Could not show the tab'
  )
}

async function report(call: Promise<unknown>, title: string): Promise<void> {
  try {
    await call
  } catch (error) {
    toast.error(title, { description: errorMessage(error) })
  }
}
