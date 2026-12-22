import {
  Bot,
  CalendarClock,
  Globe,
  GitBranch,
  GitPullRequest,
  Link2,
  MessageSquare,
  SquareTerminal,
  Ticket,
  type LucideIcon
} from 'lucide-react'
import { toast } from 'sonner'
import type { LinkKind } from '@shared/board'
import { errorMessage } from '@renderer/lib/errors'
import { openTarget } from '@renderer/lib/openTarget'

const LINK_ICONS: Record<LinkKind, LucideIcon> = {
  pr: GitPullRequest,
  branch: GitBranch,
  ticket: Ticket,
  slack: MessageSquare,
  'claude-session': Bot,
  'herdr-pane': SquareTerminal,
  url: Globe,
  meeting: CalendarClock
}

export function linkIcon(kind: LinkKind | null): LucideIcon {
  return kind ? LINK_ICONS[kind] : Link2
}

/** Runs a Board action and shows a toast when it fails. */
export async function attempt(title: string, action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action()
    return true
  } catch (error) {
    toast.error(title, { description: errorMessage(error) })
    return false
  }
}

/** Opens a web page in the browser (in browser mode's demo, a toast says what would open). */
export function openUrl(url: string): void {
  openTarget({ kind: 'url', url })
}
