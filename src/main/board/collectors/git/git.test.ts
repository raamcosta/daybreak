import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// File events can be slow to arrive while the whole suite runs.
const waitFor = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5000 })
import { FakeClock } from '../../testSupport'
import { testContext, type TestContext } from '../testContext'
import { GitCollector, RepoRegistry, findRepoRoot, readBranch } from '.'

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'init.defaultBranch=main',
      ...args
    ],
    { cwd, stdio: 'ignore' }
  )
}

async function makeRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  git(path, 'init')
  git(path, 'commit', '--allow-empty', '-m', 'first')
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let dir: string
let repo: string
let repos: RepoRegistry
let collector: GitCollector
let ctx: TestContext

function start(watchedRepos: string[] = [repo], retryMs = 60_000): void {
  repos = new RepoRegistry()
  ctx = testContext({ settings: { watchedRepos } })
  collector = new GitCollector({ repos, settleMs: 20, retryMs })
  collector.start(ctx)
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'git-input-')))
  repo = join(dir, 'app')
  await makeRepo(repo)
})

afterEach(async () => {
  collector?.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('the git input', () => {
  it('sends the new branch, with the one before, when a watched repo switches', async () => {
    start()
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    expect(ctx.events).toHaveLength(0)
    git(repo, 'checkout', '-b', 'feature/ABC-101-onboarding')
    await waitFor(() => expect(ctx.kinds('branch')).toHaveLength(1))
    expect(ctx.kinds('branch')[0]).toMatchObject({
      source: 'git',
      payload: {
        repoPath: repo,
        repoName: 'app',
        branch: 'feature/ABC-101-onboarding',
        previous: 'main'
      },
      keys: [`branch:${repo}@feature/ABC-101-onboarding`, 'ticket:ABC-101']
    })
    git(repo, 'checkout', 'main')
    await waitFor(() => expect(ctx.kinds('branch')).toHaveLength(2))
    expect(ctx.kinds('branch')[1].payload).toMatchObject({
      branch: 'main',
      previous: 'feature/ABC-101-onboarding'
    })
  })

  it('skips a detached HEAD and keeps the last branch', async () => {
    start()
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    git(repo, 'checkout', '--detach')
    await pause(150)
    expect(ctx.events).toHaveLength(0)
    git(repo, 'checkout', 'main')
    await pause(150)
    expect(ctx.events).toHaveLength(0)
    git(repo, 'checkout', '-b', 'next')
    await waitFor(() => expect(ctx.kinds('branch')).toHaveLength(1))
    expect(ctx.kinds('branch')[0].payload).toMatchObject({ branch: 'next', previous: 'main' })
  })

  it('watches repos the registry learns about at runtime, worktrees included', async () => {
    const worktree = join(dir, 'app-wt')
    git(repo, 'worktree', 'add', '-b', 'fix/popup', worktree)
    start([])
    expect(collector.status().message).toBe('No repos to watch yet')
    repos.add(worktree)
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    git(worktree, 'checkout', '-b', 'fix/XYZ-12')
    await waitFor(() => expect(ctx.kinds('branch')).toHaveLength(1))
    expect(ctx.kinds('branch')[0].payload).toMatchObject({
      repoPath: worktree,
      branch: 'fix/XYZ-12',
      previous: 'fix/popup'
    })
  })

  it('stops watching a deleted repo, and finds it again when it comes back', async () => {
    start([repo], 100)
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    await rm(repo, { recursive: true, force: true })
    await waitFor(() =>
      expect(collector.status().message).toBe('No repos to watch yet, 1 repo not found')
    )
    await makeRepo(repo)
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    git(repo, 'checkout', '-b', 'again')
    await waitFor(() => expect(ctx.kinds('branch')).toHaveLength(1))
  })

  it('follows changes to the watched repos setting', async () => {
    const other = join(dir, 'other')
    await makeRepo(other)
    start([])
    ctx.setSettings({ watchedRepos: [other, join(dir, 'missing')] })
    await waitFor(() =>
      expect(collector.status().message).toBe('Watching 1 repo, 1 repo not found')
    )
    ctx.setSettings({ watchedRepos: [] })
    expect(collector.status().message).toBe('No repos to watch yet')
  })

  it('stops every watcher and timer', async () => {
    const clock = new FakeClock(0)
    repos = new RepoRegistry()
    ctx = testContext({ clock, settings: { watchedRepos: [repo] } })
    collector = new GitCollector({ repos })
    collector.start(ctx)
    await waitFor(() => expect(collector.status().message).toBe('Watching 1 repo'))
    collector.stop()
    expect(clock.pending).toBe(0)
    expect(collector.status().state).toBe('off')
  })
})

describe('repo helpers', () => {
  it('finds the repo of a folder inside it and reads a worktree branch', async () => {
    const worktree = join(dir, 'app-wt')
    git(repo, 'worktree', 'add', '-b', 'fix/popup', worktree)
    await mkdir(join(worktree, 'src', 'deep'), { recursive: true })
    expect(await findRepoRoot(join(worktree, 'src', 'deep'))).toBe(worktree)
    expect(await readBranch(worktree)).toBe('fix/popup')
    expect(await readBranch(repo)).toBe('main')
    expect(await findRepoRoot(dir)).toBeNull()
  })
})
