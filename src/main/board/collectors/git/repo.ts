import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** What `HEAD` says. `branch` is null on a detached HEAD outside a rebase; `sha` is then set. */
export interface HeadState {
  branch: string | null
  sha: string | null
}

const SHORT_SHA = 7

/**
 * The real git folder of a repo: `<repo>/.git` when it is a folder, or the
 * folder a `.git` file points to (`gitdir: …`), as in worktrees and
 * submodules. null when the repo has no `.git` (or it can't be read).
 */
export async function resolveGitDir(repoPath: string): Promise<string | null> {
  const dotGit = join(repoPath, '.git')
  try {
    const info = await stat(dotGit)
    if (info.isDirectory()) return dotGit
    if (!info.isFile()) return null
    const text = await readFile(dotGit, 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(text)
    if (!match) return null
    const target = match[1].trim()
    return isAbsolute(target) ? target : resolve(repoPath, target)
  } catch {
    return null
  }
}

/**
 * Reads `HEAD` in a git folder. A detached HEAD during a rebase reports the
 * branch being rebased (from `rebase-merge/head-name` or
 * `rebase-apply/head-name`), so a rebase doesn't look like a branch switch.
 * null when `HEAD` can't be read.
 */
export async function readHead(gitDir: string): Promise<HeadState | null> {
  let text: string
  try {
    text = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim()
  } catch {
    return null
  }
  const ref = /^ref:\s*(.+)$/.exec(text)
  if (ref) return { branch: branchName(ref[1]), sha: null }
  if (!/^[0-9a-f]{7,64}$/i.test(text)) return null
  for (const folder of ['rebase-merge', 'rebase-apply']) {
    try {
      const head = (await readFile(join(gitDir, folder, 'head-name'), 'utf8')).trim()
      if (head.startsWith('refs/heads/')) return { branch: branchName(head), sha: text }
    } catch {
      // Not in this kind of rebase.
    }
  }
  return { branch: null, sha: text.slice(0, SHORT_SHA) }
}

/** The branch of a repo folder, or null (not a repo, detached, or unreadable). */
export async function readBranch(repoPath: string): Promise<string | null> {
  const gitDir = await resolveGitDir(repoPath)
  if (!gitDir) return null
  return (await readHead(gitDir))?.branch ?? null
}

/**
 * The repo a folder is in: the nearest folder at or above it with a `.git`
 * (a folder or a worktree's `.git` file). null when there is none.
 */
export async function findRepoRoot(folder: string): Promise<string | null> {
  let current = resolve(folder)
  for (;;) {
    try {
      await stat(join(current, '.git'))
      return current
    } catch {
      // Not here; try the parent.
    }
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/** The repo's short name for the board, e.g. `daybreak`. */
export function repoName(repoPath: string): string {
  return basename(repoPath)
}

function branchName(ref: string): string {
  const trimmed = ref.trim()
  return trimmed.startsWith('refs/heads/') ? trimmed.slice('refs/heads/'.length) : trimmed
}
