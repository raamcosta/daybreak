/**
 * The icons a routine or a source can pick, by their lucide name. The builder
 * chat gets this list, the form's picker shows it, and the renderer maps each
 * name to its component. Kept short so the app ships only these icons.
 */
export const ENTRY_ICONS = [
  // Time
  'calendar',
  'calendar-check',
  'calendar-clock',
  'clock',
  'alarm-clock',
  'timer',
  'hourglass',
  'sunrise',
  'coffee',
  'repeat',
  'refresh-cw',
  // Code
  'git-pull-request',
  'git-branch',
  'git-commit-horizontal',
  'git-merge',
  'folder-git-2',
  'code',
  'braces',
  'terminal',
  'bug',
  'test-tube-diagonal',
  'rocket',
  'package',
  'workflow',
  'cpu',
  // Talk
  'mail',
  'inbox',
  'send',
  'message-square',
  'messages-square',
  'at-sign',
  'bell',
  'megaphone',
  'users',
  'user-check',
  'handshake',
  // Docs and notes
  'file-text',
  'files',
  'file-spreadsheet',
  'notebook-pen',
  'book-open',
  'book-marked',
  'newspaper',
  'pen-line',
  'presentation',
  'clipboard-list',
  'clipboard-check',
  // Tasks
  'ticket',
  'kanban',
  'list-checks',
  'list-todo',
  'check-check',
  'target',
  'flag',
  'briefcase',
  // Money
  'receipt',
  'wallet',
  'credit-card',
  'banknote',
  'landmark',
  'scale',
  // Numbers
  'chart-line',
  'chart-bar',
  'chart-pie',
  'trending-up',
  'gauge',
  'activity',
  // Systems
  'database',
  'server',
  'cloud',
  'cloud-upload',
  'folder',
  'archive',
  'globe',
  'link',
  'search',
  'eye',
  'monitor',
  // Safety
  'shield-check',
  'shield-alert',
  'lock',
  'key-round',
  'siren',
  // Ideas and helpers
  'bot',
  'sparkles',
  'brain',
  'lightbulb',
  'zap',
  'flame',
  'star',
  'heart-pulse',
  'wrench',
  'hammer',
  'settings',
  'layers',
  'puzzle'
] as const

export type EntryIconName = (typeof ENTRY_ICONS)[number]

const KNOWN: ReadonlySet<string> = new Set(ENTRY_ICONS)

/** True for a name on the list. Anything else shows the default icon. */
export function isEntryIcon(name: unknown): name is EntryIconName {
  return typeof name === 'string' && KNOWN.has(name)
}
