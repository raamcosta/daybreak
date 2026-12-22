import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IdeProjects } from '@shared/board'
import { RepoRegistry } from '../git'
import { testContext, type TestContext } from '../testContext'
import { IdeCollector, parseOpenProjects } from '.'

const FIXTURE = join(__dirname, 'fixtures', 'recentProjects.xml')
const waitFor = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5000 })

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

let home: string
let repos: RepoRegistry
let ctx: TestContext
let collector: IdeCollector

/** Android Studio's settings folder of one version, with this `recentProjects.xml`. */
async function studioFolder(version: string, xml: string): Promise<string> {
  const options = join(
    home,
    'Library',
    'Application Support',
    'Google',
    `AndroidStudio${version}`,
    'options'
  )
  await mkdir(options, { recursive: true })
  const file = join(options, 'recentProjects.xml')
  await writeFile(file, xml)
  return file
}

function payloads(): IdeProjects[] {
  return ctx.kinds('projects').map((event) => event.payload as IdeProjects)
}

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'ide-')))
  const app = join(home, 'code', 'app')
  await mkdir(app, { recursive: true })
  git(app, 'init')
  git(app, 'commit', '--allow-empty', '-m', 'first')
  git(app, 'worktree', 'add', '-b', 'ABC-456-offline', join(home, 'code', 'app-wt'))
  repos = new RepoRegistry()
  ctx = testContext()
})

afterEach(async () => {
  collector?.stop()
  await rm(home, { recursive: true, force: true })
})

function start(): void {
  collector = new IdeCollector({ repos, home, settleMs: 20 })
  collector.start(ctx)
}

describe('the IDE input', () => {
  it('reads only the open projects, with $USER_HOME$ and entities expanded', async () => {
    const xml = await readFile(FIXTURE, 'utf8')
    expect(parseOpenProjects(xml, '/Users/me')).toEqual([
      {
        name: 'AcmeApp',
        path: '/Users/me/code/app-wt',
        frameTitle: 'AcmeApp – Offline & more.kt',
        activatedAt: 1795709147923
      }
    ])
  })

  it("sends Android Studio's open projects with their repo and branch, and watches the repo", async () => {
    await studioFolder('2026.2.2', await readFile(FIXTURE, 'utf8'))
    start()

    await waitFor(() => expect(payloads()).toHaveLength(1))
    const worktree = join(home, 'code', 'app-wt')
    expect(payloads()[0]).toEqual({
      bundleId: 'com.google.android.studio',
      app: 'Android Studio',
      projects: [
        {
          name: 'AcmeApp',
          path: worktree,
          repoPath: worktree,
          branch: 'ABC-456-offline',
          frameTitle: 'AcmeApp – Offline & more.kt',
          activatedAt: 1795709147923
        }
      ]
    })
    expect(ctx.kinds('projects')[0].keys).toEqual([])
    expect(repos.list()).toEqual([worktree])
    expect(collector.status()).toMatchObject({ state: 'live', message: 'Android Studio' })
  })

  it('sends the list again when the IDE opens or closes a project, and not when nothing changed', async () => {
    const file = await studioFolder('2026.2.2', await readFile(FIXTURE, 'utf8'))
    start()
    await waitFor(() => expect(payloads()).toHaveLength(1))

    const both = (await readFile(FIXTURE, 'utf8')).replace(
      'frameTitle="AcmeApp – Sync.kt [AcmeApp.app.main]"',
      'frameTitle="AcmeApp – Sync.kt [AcmeApp.app.main]" opened="true"'
    )
    await writeFile(file, both)
    await waitFor(() => expect(payloads()).toHaveLength(2))
    expect(payloads()[1].projects.map((project) => project.branch)).toEqual([
      'main',
      'ABC-456-offline'
    ])

    await writeFile(file, both)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(payloads()).toHaveLength(2)
  })

  it('reads the settings folder of the version used last', async () => {
    const old = await studioFolder('2026.1.2', '<application />')
    await utimes(old, new Date(2026, 0, 1), new Date(2026, 0, 1))
    await studioFolder('2026.2.2', await readFile(FIXTURE, 'utf8'))
    start()

    await waitFor(() => expect(payloads()).toHaveLength(1))
    expect(payloads()[0].projects).toHaveLength(1)
  })

  it('says so when no JetBrains IDE is found', async () => {
    start()
    await waitFor(() => expect(collector.status().message).toBe('No JetBrains IDE found'))
    expect(payloads()).toEqual([])
  })
})
