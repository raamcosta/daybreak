import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkKey, type ClaudeSession } from '@shared/board'
import { RepoRegistry } from '../git'
import { testContext, type TestContext } from '../testContext'
import { ClaudeSessionsCollector, SessionRegistry, commandFolders } from '.'

// File events can be slow to arrive while the whole suite runs.
const waitFor = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5000 })

const SESSION = '5e55-0001'

let dir: string
let main: string
let other: string
let projects: string
let transcript: string
let sessions: SessionRegistry
let repos: RepoRegistry
let collector: ClaudeSessionsCollector
let ctx: TestContext

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

async function repo(path: string, branch: string): Promise<void> {
  await mkdir(join(path, 'src'), { recursive: true })
  git(path, 'init', '-q')
  git(path, 'checkout', '-q', '-b', branch)
}

/** The fixture, with the test's own repo folders in it. */
async function fixture(): Promise<string> {
  const text = await readFile(join(__dirname, 'fixtures', 'session.jsonl'), 'utf8')
  return text.replaceAll('{{MAIN}}', main).replaceAll('{{OTHER}}', other)
}

function start(options: { tailBytes?: number } = {}): void {
  ctx = testContext()
  collector = new ClaudeSessionsCollector({
    sessions,
    repos,
    projectsDir: projects,
    settleMs: 20,
    findRetryMs: 50,
    ...options
  })
  collector.start(ctx)
}

const summaries = (): ClaudeSession[] =>
  ctx.kinds('session').map((event) => event.payload as ClaudeSession)

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'claude-sessions-')))
  main = join(dir, 'acme-app')
  other = join(dir, 'daybreak')
  await repo(main, 'fix/hide-popup-window')
  await repo(other, 'board-titles')
  projects = join(dir, 'projects')
  await mkdir(join(projects, '-Users-me-acme-app'), { recursive: true })
  transcript = join(projects, '-Users-me-acme-app', `${SESSION}.jsonl`)
  sessions = new SessionRegistry()
  repos = new RepoRegistry()
})

afterEach(async () => {
  collector?.stop()
  await rm(dir, { recursive: true, force: true })
})

describe('the Claude sessions input', () => {
  it('sums up a session: my messages, its title, and the repos it works in', async () => {
    await writeFile(transcript, await fixture())
    sessions.add(SESSION)
    start()
    await waitFor(() => expect(summaries()).toHaveLength(1))

    const [event] = ctx.kinds('session')
    expect(event.source).toBe('claude')
    expect(summaries()[0]).toMatchObject({
      sessionId: SESSION,
      // The title I gave it beats Claude Code's own.
      title: 'ABC-811 board session titles',
      // Mine only: no reminders, commands, tool output or other sessions' messages.
      prompts: [
        'Look at the Board in daybreak: it thinks every tab is on the popup branch',
        'Now make the tab name the last resort',
        'And write tests first'
      ],
      cwd: main,
      repos: [
        { repoPath: other, branch: 'board-titles', edits: 1, touches: 1 },
        { repoPath: main, branch: 'fix/hide-popup-window', edits: 0, touches: 2 }
      ]
    })
    expect(event.keys).toEqual([
      `claude-session:${SESSION}`,
      `branch:${other}@board-titles`,
      'ticket:ABC-811'
    ])
    // The git input watches the repos a session works in.
    expect(repos.list().sort()).toEqual([main, other].sort())
  })

  it('reads only what was added, and sends again only when the summary changes', async () => {
    await writeFile(transcript, await fixture())
    sessions.add(SESSION)
    start()
    await waitFor(() => expect(summaries()).toHaveLength(1))

    const line = (o: unknown): string => `${JSON.stringify(o)}\n`
    await appendFile(transcript, line({ type: 'last-prompt', sessionId: SESSION }))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(summaries()).toHaveLength(1)

    await appendFile(
      transcript,
      line({
        type: 'user',
        sessionId: SESSION,
        cwd: main,
        timestamp: '2026-11-26T10:00:00.000Z',
        origin: { kind: 'human' },
        message: { role: 'user', content: 'Ship it' }
      })
    )
    await waitFor(() => expect(summaries()).toHaveLength(2))
    expect(summaries()[1].prompts).toEqual([
      'Now make the tab name the last resort',
      'And write tests first',
      'Ship it'
    ])
  })

  it('says the app the session last ran in, as its newest turn says', async () => {
    const line = (o: unknown): string => `${JSON.stringify(o)}\n`
    const turn = (entrypoint: string, content: string): string =>
      line({
        type: 'user',
        sessionId: SESSION,
        cwd: main,
        entrypoint,
        timestamp: '2026-11-26T10:00:00.000Z',
        origin: { kind: 'human' },
        message: { role: 'user', content }
      })
    await writeFile(transcript, turn('cli', 'Start in herdr'))
    sessions.add(SESSION)
    start()
    await waitFor(() => expect(summaries()).toHaveLength(1))
    expect(summaries()[0].entrypoint).toBe('cli')

    await appendFile(transcript, turn('t3-code', 'Go on in T3'))
    await waitFor(() => expect(summaries()).toHaveLength(2))
    expect(summaries()[1].entrypoint).toBe('t3-code')
  })

  it('links the threads, PRs and tickets I paste, even past where a message is cut', async () => {
    const thread = 'https://acme.slack.com/archives/C0B1/p1797376551371509'
    const pr = 'https://github.com/acme/app/pull/54'
    const line = (o: unknown): string => `${JSON.stringify(o)}\n`
    const mine = (content: string): string =>
      line({
        type: 'user',
        sessionId: SESSION,
        cwd: main,
        timestamp: '2026-11-26T10:00:00.000Z',
        origin: { kind: 'human' },
        message: { role: 'user', content }
      })
    await writeFile(
      transcript,
      mine(
        `\n<pasted_content id="dfed">\ninvestigate this for me\n\n${thread}\n</pasted_content id="dfed">\n`
      ) +
        mine(`${'and '.repeat(100)}the fix is in ${pr}/files, see https://docs.acme.com/retries`) +
        mine('also https://acme.atlassian.net/browse/ABC-12, and the thread again: ' + thread) +
        // Tool output and reminders are not mine, whatever links they hold.
        mine('<system-reminder>https://github.com/acme/app/pull/99</system-reminder>')
    )
    sessions.add(SESSION)
    start()
    await waitFor(() => expect(summaries()).toHaveLength(1))

    const [event] = ctx.kinds('session')
    expect(summaries()[0].prompts[0]).toBe(`investigate this for me ${thread}`)
    expect(summaries()[0].links).toEqual([
      linkKey.slack(thread),
      linkKey.pr(pr),
      linkKey.ticket('ABC-12')
    ])
    expect(event.keys).toEqual([
      `claude-session:${SESSION}`,
      linkKey.slack(thread),
      linkKey.pr(pr),
      linkKey.ticket('ABC-12')
    ])
  })

  it('finds a transcript that is written after the session is known', async () => {
    sessions.add(SESSION)
    start()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(summaries()).toHaveLength(0)

    await writeFile(transcript, await fixture())
    await waitFor(() => expect(summaries()).toHaveLength(1))
  })

  it('reads only the end of a long transcript on start', async () => {
    const filler = `${JSON.stringify({ type: 'data-flow-records', blob: 'x'.repeat(5000) })}\n`
    await writeFile(transcript, filler.repeat(20) + (await fixture()))
    sessions.add(SESSION)
    start({ tailBytes: 4000 })
    await waitFor(() => expect(summaries()).toHaveLength(1))
    expect(summaries()[0].title).toBe('ABC-811 board session titles')
  })
})

describe('commandFolders', () => {
  it('finds the folders a command works in', () => {
    expect(commandFolders('cd ~/code/daybreak && npm test')).toEqual(['~/code/daybreak'])
    expect(commandFolders('git -C "/a b/repo" status; cd /tmp')).toEqual(['/a b/repo', '/tmp'])
    expect(commandFolders('echo abcd /x')).toEqual([])
  })
})
