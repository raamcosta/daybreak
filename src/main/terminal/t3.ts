import { readdir, readFile } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import { T3_ID_PREFIX, paneHost } from '@shared/board'
import type { ClaudePaneOptions, Herdr, HerdrPane } from './herdr'
import {
  T3Error,
  importedThreadId,
  listThreads,
  openThread,
  sessionOfThread,
  type T3Deps,
  type T3Thread
} from './t3Cli'
import { SESSION_ID } from './shell'

export interface T3BackendDeps extends T3Deps {
  /** The folders T3 Code owns, from Settings. */
  projects(): string[]
  /** How long to wait for a new thread's Claude session to be written. Default: 60 s. */
  sessionWaitMs?: number
  sessionPollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** What the app asks of T3 Code. Panes are threads, with ids that start with `t3:`. */
export interface T3Backend {
  /** Whether a folder is in one of the T3 projects. */
  owns(folder: string): boolean
  /** The thread that runs a session, when T3 has one (settled or not). */
  threadOfSession(sessionId: string): Promise<T3Thread | null>
  /** A new thread with the draft as its first message, focused. */
  startThread(
    options: ClaudePaneOptions & { draft: string }
  ): Promise<HerdrPane & { sessionId: string | null }>
  focusThread(thread: T3Thread): Promise<void>
  paneExists(paneId: string): Promise<boolean>
  focusTab(target: Pick<HerdrPane, 'workspaceId' | 'tabId'>): Promise<void>
}

const Started = z.union([z.object({ threadId: z.string() }), z.object({ id: z.string() })])
const Config = z.object({ instanceId: z.string(), model: z.string() })

export function t3Backend(deps: T3BackendDeps): T3Backend {
  const allThreads = async (): Promise<T3Thread[]> => {
    const lists = await Promise.all(deps.projects().map((folder) => listThreads(deps, folder)))
    return lists.flat()
  }
  const threadOfPane = async (id: string): Promise<T3Thread | null> => {
    const threadId = id.slice(T3_ID_PREFIX.length)
    return (await allThreads()).find((thread) => thread.threadId === threadId) ?? null
  }
  const backend: T3Backend = {
    owns: (folder) => deps.projects().some((project) => inside(folder, project)),
    async threadOfSession(sessionId) {
      if (!SESSION_ID.test(sessionId)) return null
      const threads = await allThreads()
      const imported = threads.find((thread) => thread.threadId === importedThreadId(sessionId))
      if (imported) return imported
      const threadId = await threadIdFromHook(deps, sessionId)
      return threads.find((thread) => thread.threadId === threadId) ?? null
    },
    async startThread(options) {
      const project = deps.projects().find((folder) => inside(options.cwd, folder))
      if (!project) throw new T3Error(`${options.cwd} is in no T3 project`)
      const args = ['thread', 'start', project, options.draft, '--title', options.tabName, '--json']
      // The project may have no default model yet: then it takes the newest thread's.
      const model = await newestModel(deps, project)
      if (model) args.push('--provider', model.instanceId, '--model', model.model)
      const result = await deps.run(deps.t3Path, args)
      if (result.exitCode !== 0) {
        throw new T3Error(`t3 thread start failed: ${(result.stderr || result.stdout).trim()}`)
      }
      const threadId = startedId(result.stdout)
      const thread = (await listThreads(deps, project)).find((each) => each.threadId === threadId)
      if (!thread) throw new T3Error(`T3 Code did not list the new thread ${threadId}`)
      await openThread(deps, thread.link)
      const pane = paneOfThread(thread)
      return { ...pane, sessionId: await waitForSession(deps, thread.threadId) }
    },
    focusThread: (thread) => openThread(deps, thread.link),
    async paneExists(paneId) {
      try {
        const thread = await threadOfPane(paneId)
        return !!thread && !thread.settled
      } catch {
        return false
      }
    },
    async focusTab(target) {
      // A thread is its own tab, so the tab id names the thread.
      const thread = await threadOfPane(target.tabId)
      if (!thread) throw new T3Error('T3 Code has no such thread now')
      await openThread(deps, thread.link)
    }
  }
  return backend
}

/**
 * herdr for everything, except what belongs to T3 Code: its threads (ids
 * that start with `t3:`), and all new Claude work in a T3 project's folder.
 * Routines always run in herdr: a thread can't take Claude's flags.
 */
export function withT3(herdr: Herdr, t3: T3Backend): Herdr {
  return {
    get defaultWorkspace() {
      return herdr.defaultWorkspace
    },
    get workspaceFolders() {
      return herdr.workspaceFolders
    },
    isRunning: () => herdr.isRunning(),
    openInTerminal: (options) => herdr.openInTerminal(options),
    openNewTab: (options) => herdr.openNewTab(options),
    paneExists: (paneId) =>
      paneHost(paneId) === 't3' ? t3.paneExists(paneId) : herdr.paneExists(paneId),
    focusTab: (target) =>
      paneHost(target.tabId) === 't3' ? t3.focusTab(target) : herdr.focusTab(target),
    async openClaudePane(options) {
      if (options.resume) {
        if (options.workspaceId !== null && paneHost(options.workspaceId) === 'herdr') {
          return herdr.openClaudePane(options)
        }
        // T3 picks a thread up again on its next message: showing it is all a resume needs.
        const thread = await t3.threadOfSession(options.resume)
        if (thread) {
          await t3.focusThread(thread)
          return { ...paneOfThread(thread), sessionId: options.resume }
        }
        return herdr.openClaudePane({ ...options, workspaceId: null, tabId: null })
      }
      // New work in a T3 folder is T3's, wherever herdr would have put it.
      const draft = options.draft?.trim()
      const forT3 =
        t3.owns(options.cwd) ||
        (options.workspaceId !== null && paneHost(options.workspaceId) === 't3')
      if (draft && forT3) return t3.startThread({ ...options, draft })
      if (options.workspaceId !== null && paneHost(options.workspaceId) === 'herdr') {
        return herdr.openClaudePane(options)
      }
      return herdr.openClaudePane({ ...options, workspaceId: null, tabId: null })
    }
  }
}

/** A thread as the pane the Board knows it by; the T3 input names them alike. */
function paneOfThread(thread: T3Thread): HerdrPane {
  return {
    workspaceId: `${T3_ID_PREFIX}${thread.group?.id ?? thread.projectId}`,
    tabId: `${T3_ID_PREFIX}${thread.threadId}`,
    paneId: `${T3_ID_PREFIX}${thread.threadId}`
  }
}

function inside(folder: string, project: string): boolean {
  const path = relative(project, folder)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

/** `t3 thread start --json` prints the new id, as JSON (a string or an object) or as plain text. */
function startedId(stdout: string): string {
  const text = stdout.trim()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // Plain text: the id alone.
  }
  if (typeof parsed === 'string' && parsed && !/\s/.test(parsed)) return parsed
  const object = Started.safeParse(parsed)
  if (object.success) return 'threadId' in object.data ? object.data.threadId : object.data.id
  throw new T3Error(`Unexpected t3 output: ${text.slice(0, 200)}`)
}

async function newestModel(deps: T3Deps, project: string): Promise<z.infer<typeof Config> | null> {
  const newest = (await listThreads(deps, project))[0]
  if (!newest) return null
  const result = await deps.run(deps.t3Path, ['thread', 'configure', newest.threadId, '--json'])
  if (result.exitCode !== 0) return null
  try {
    const parsed = Config.safeParse(JSON.parse(result.stdout))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The thread whose hook file holds this session. */
async function threadIdFromHook(deps: T3Deps, sessionId: string): Promise<string | null> {
  let files: string[]
  try {
    files = await readdir(deps.sessionsDir)
  } catch {
    return null
  }
  for (const file of files) {
    if (file.startsWith('.')) continue
    const held = await readFile(join(deps.sessionsDir, file), 'utf8').catch(() => '')
    if (held.trim() === sessionId) return file
  }
  return null
}

const SESSION_WAIT_MS = 60_000
const SESSION_POLL_MS = 250

/** The new thread's Claude session, once the hook writes it; null when it doesn't in time. */
async function waitForSession(deps: T3BackendDeps, threadId: string): Promise<string | null> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const giveUpAt = now() + (deps.sessionWaitMs ?? SESSION_WAIT_MS)
  for (;;) {
    const session = await sessionOfThread(deps, threadId)
    if (session) return session
    if (now() >= giveUpAt) return null
    await sleep(deps.sessionPollMs ?? SESSION_POLL_MS)
  }
}
