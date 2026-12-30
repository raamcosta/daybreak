import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { execFileRunner, type CommandRunner } from './commandRunner'
import { programPath } from './programPath'
import { SESSION_ID } from './shell'

/** A thread as `t3 thread list --json` gives it: the fields Daybreak uses. */
export const T3Thread = z.object({
  threadId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().nullable().catch(null),
  /** Opens the thread in the desktop app. */
  link: z.string(),
  /** `idle`, `running` or `completed`. */
  status: z.string(),
  /** Settled threads leave T3's active list; a new message brings one back. */
  settled: z.boolean().catch(false),
  waitingForInput: z.boolean().catch(false),
  group: z.object({ id: z.string(), name: z.string() }).nullable().optional().catch(null)
})
export type T3Thread = z.infer<typeof T3Thread>

export class T3Error extends Error {}

/** What reaches T3 Code: its CLI talks to the running desktop app. */
export interface T3Deps {
  run: CommandRunner
  /** Full path, because an app opened from the Dock doesn't get the login shell's PATH. */
  t3Path: string
  /** The macOS app that a thread link opens in. */
  appName: string
  /** Where a hook writes the Claude session of each thread started in T3, one file per thread. */
  sessionsDir: string
}

export const T3_APP_NAME = 'T3 Code (Beta)'

export function defaultT3Deps(sessionsDir: string): T3Deps {
  return { run: execFileRunner, t3Path: programPath('t3'), appName: T3_APP_NAME, sessionsDir }
}

/** A project's threads, newest first. Rejects when T3 Code doesn't answer. */
export async function listThreads(deps: T3Deps, folder: string): Promise<T3Thread[]> {
  const result = await deps.run(deps.t3Path, ['thread', 'list', '--project', folder, '--json'])
  if (result.exitCode !== 0) {
    throw new T3Error(`t3 thread list failed: ${(result.stderr || result.stdout).trim()}`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(result.stdout)
  } catch {
    throw new T3Error(`Unexpected t3 output: ${result.stdout.trim().slice(0, 200)}`)
  }
  if (!Array.isArray(raw)) throw new T3Error('Unexpected t3 output: not a list of threads')
  // One odd thread must not hide the others.
  return raw.flatMap((item) => {
    const parsed = T3Thread.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

/** Brings T3 Code to the front on the thread. Its https link opens in the app itself. */
export async function openThread(deps: T3Deps, link: string): Promise<void> {
  const result = await deps.run('open', ['-a', deps.appName, link])
  if (result.exitCode !== 0) {
    throw new T3Error(`Could not open the thread in ${deps.appName}: ${result.stderr.trim()}`)
  }
}

const IMPORTED = 'import:claudeAgent:'

/**
 * The Claude Code session a thread runs. An imported thread carries it in
 * its id; one started in T3 has it only in the hook's file. null: not known.
 */
export async function sessionOfThread(deps: T3Deps, threadId: string): Promise<string | null> {
  if (threadId.startsWith(IMPORTED)) {
    const id = threadId.slice(IMPORTED.length)
    return SESSION_ID.test(id) ? id : null
  }
  // A thread id is T3's, never a path: anything with a slash can't be one of its files.
  if (threadId !== basename(threadId) || threadId.startsWith('.')) return null
  try {
    const id = (await readFile(join(deps.sessionsDir, threadId), 'utf8')).trim()
    return SESSION_ID.test(id) ? id : null
  } catch {
    return null
  }
}

/** The thread of a session, for imported threads, whose id says it. */
export function importedThreadId(sessionId: string): string {
  return `${IMPORTED}${sessionId}`
}
