import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { linkKeysIn, parseKey } from '@shared/board'

/** How many of my messages a summary keeps. */
export const MAX_PROMPTS = 3
/** Each message is cut to this many characters. */
export const PROMPT_CHARS = 300
/** How many links from my messages a summary keeps. */
export const MAX_PROMPT_LINKS = 20
/** Only this many of the latest tool calls count, so old work fades out. */
export const MAX_TOUCHES = 200

export type TouchKind = 'edit' | 'touch'

/** One tool call that names a file or folder. */
export interface Touch {
  path: string
  kind: TouchKind
  at: number
}

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS'])

/** Text Claude Code puts in a user turn that I didn't type. */
const NOT_MINE = [
  /^</,
  /^This session is being continued/,
  /^\[Request interrupted/,
  /^Caveat:/,
  /^Base directory for this skill/
]

/** Text I pasted comes wrapped in these tags; what is inside is still mine. */
const PASTE_TAG = /<\/?pasted_content\b[^>]*>/g

/**
 * Links that name the work: a Slack thread, a PR or a ticket. Other web links in a
 * message are often only reading matter, so they don't tie the session to anything.
 */
const WORK_LINKS = new Set(['slack', 'pr', 'ticket'])

/**
 * What a transcript says so far, taken in one line at a time. Only reads: the
 * lines come from Claude Code's own `.jsonl` files.
 */
export class TranscriptState {
  customTitle: string | null = null
  aiTitle: string | null = null
  cwd: string | null = null
  /** The app the newest turn ran in, e.g. `cli` or `t3-code`. */
  entrypoint: string | null = null
  updatedAt = 0
  readonly prompts: string[] = []
  /** Link keys of the Slack threads, PRs and tickets I linked in my messages, oldest first. */
  readonly promptLinks: string[] = []
  readonly touches: Touch[] = []

  get title(): string | null {
    return this.customTitle ?? this.aiTitle
  }

  /** Takes in one line of the transcript. Lines that aren't JSON are skipped. */
  add(line: string): void {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(entry)) return
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
    if (Number.isFinite(at)) this.updatedAt = Math.max(this.updatedAt, at)
    switch (entry.type) {
      case 'custom-title':
        if (typeof entry.customTitle === 'string' && entry.customTitle.trim()) {
          this.customTitle = entry.customTitle.trim()
        }
        return
      case 'ai-title':
        if (typeof entry.aiTitle === 'string' && entry.aiTitle.trim()) {
          this.aiTitle = entry.aiTitle.trim()
        }
        return
      case 'user':
        if (entry.isSidechain === true) return
        if (typeof entry.cwd === 'string') this.cwd = entry.cwd
        if (typeof entry.entrypoint === 'string') this.entrypoint = entry.entrypoint
        this.addPrompt(entry)
        return
      case 'assistant':
        if (entry.isSidechain === true) return
        if (typeof entry.cwd === 'string') this.cwd = entry.cwd
        if (typeof entry.entrypoint === 'string') this.entrypoint = entry.entrypoint
        this.addTools(entry, Number.isFinite(at) ? at : this.updatedAt)
        return
    }
  }

  private addPrompt(entry: Record<string, unknown>): void {
    if (entry.isMeta === true) return
    const origin = isRecord(entry.origin) ? entry.origin.kind : undefined
    if (origin !== undefined && origin !== 'human') return
    const text = promptText(entry.message)?.replace(PASTE_TAG, '').trim()
    if (!text || NOT_MINE.some((pattern) => pattern.test(text))) return
    // From the whole message: the copy kept below may be cut before a link.
    for (const key of linkKeysIn(text)) {
      const kind = parseKey(key)?.kind
      if (kind && WORK_LINKS.has(kind) && !this.promptLinks.includes(key)) {
        this.promptLinks.push(key)
      }
    }
    if (this.promptLinks.length > MAX_PROMPT_LINKS) {
      this.promptLinks.splice(0, this.promptLinks.length - MAX_PROMPT_LINKS)
    }
    const flat = text.replace(/\s+/g, ' ').trim()
    this.prompts.push(flat.length > PROMPT_CHARS ? `${flat.slice(0, PROMPT_CHARS - 1)}…` : flat)
    if (this.prompts.length > MAX_PROMPTS) this.prompts.splice(0, this.prompts.length - MAX_PROMPTS)
  }

  private addTools(entry: Record<string, unknown>, at: number): void {
    const message = entry.message
    if (!isRecord(message) || !Array.isArray(message.content)) return
    const cwd = typeof entry.cwd === 'string' ? entry.cwd : this.cwd
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== 'tool_use' || !isRecord(block.input)) continue
      const name = typeof block.name === 'string' ? block.name : ''
      const input = block.input
      if (EDIT_TOOLS.has(name)) {
        this.touch(stringOf(input.file_path) ?? stringOf(input.notebook_path), 'edit', cwd, at)
      } else if (READ_TOOLS.has(name)) {
        this.touch(stringOf(input.file_path) ?? stringOf(input.path), 'touch', cwd, at)
      } else if (name === 'Bash') {
        for (const folder of commandFolders(stringOf(input.command) ?? '')) {
          this.touch(folder, 'touch', cwd, at)
        }
      }
    }
  }

  private touch(path: string | null, kind: TouchKind, cwd: string | null, at: number): void {
    if (!path) return
    const full = fullPath(path, cwd)
    if (!full) return
    this.touches.push({ path: full, kind, at })
    if (this.touches.length > MAX_TOUCHES) this.touches.splice(0, this.touches.length - MAX_TOUCHES)
  }
}

/** The folders a shell command works in: `cd <folder>` and `git -C <folder>`. */
export function commandFolders(command: string): string[] {
  const found: string[] = []
  for (const match of command.matchAll(
    /(?:^|[;&|(]\s*|\s)(?:cd|git\s+-C)\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g
  )) {
    found.push(match[1].replace(/^["']|["']$/g, ''))
  }
  return found
}

function promptText(message: unknown): string | null {
  if (!isRecord(message)) return null
  const content = message.content
  if (typeof content === 'string') return content.trim() || null
  if (!Array.isArray(content)) return null
  // A turn that answers a tool call is the tool's output, not me.
  if (content.some((block) => isRecord(block) && block.type === 'tool_result')) return null
  const text = content
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block as { text: string }).text)
    .join('\n')
    .trim()
  return text || null
}

function fullPath(path: string, cwd: string | null): string | null {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  if (isAbsolute(path)) return resolve(path)
  return cwd ? resolve(cwd, path) : null
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
