import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { guardScriptPath, type GuardLocation } from '../claude'
import type { ClaudeEnvironment } from '../pipeline'
import { RoutinesRepo } from '../routines'

/*
 * A temp routines folder with git and the fake `claude` for builder tests.
 * The real Claude CLI and ~/routines are never used.
 */

export const FAKE_CLAUDE = resolve('test/fake-claude/claude')

export interface FakeCall {
  argv: string[]
  cwd: string
  prompt: string
  fixture: string | null
}

export interface Route {
  /** Text in the prompt. */
  match: string
  /** Fixture names from test/fake-claude/fixtures, or paths from `fixture()`. */
  fixtures: string[]
}

export interface BuilderHarness {
  root: string
  repo: RoutinesRepo
  guard: GuardLocation
  claude: () => Promise<ClaudeEnvironment>
  put(path: string, content: string): Promise<void>
  read(path: string): Promise<string>
  /** Writes a fake claude answer that writes files under the routines folder, then says `text`. */
  fixture(name: string, writes: Record<string, string>, text: string): Promise<string>
  setRoutes(routes: Route[]): Promise<void>
  calls(): Promise<FakeCall[]>
  flag(call: FakeCall, name: string): string | undefined
  cleanup(): Promise<void>
}

export async function builderHarness(routes: Route[]): Promise<BuilderHarness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-builder-')))
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-builder-fake-')))
  const routesPath = join(scratch, 'routes.json')
  const logPath = join(scratch, 'calls.ndjson')
  const setRoutes = (next: Route[]): Promise<void> =>
    writeFile(routesPath, JSON.stringify({ routes: next, log: logPath }))
  await setRoutes(routes)

  const repo = new RoutinesRepo({ root })
  await repo.ensure()
  const guard: GuardLocation = {
    nodePath: process.execPath,
    scriptPath: guardScriptPath({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
  }
  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }

  return {
    root,
    repo,
    guard,
    claude: async () => ({
      binary: FAKE_CLAUDE,
      env: { ...process.env, FAKE_CLAUDE_ROUTES: routesPath, FAKE_CLAUDE_FIXTURE: 'error-result' }
    }),
    put,
    read: (path) => readFile(join(root, path), 'utf8'),
    async fixture(name, writes, text) {
      const path = join(scratch, `${name}.ndjson`)
      const lines = [
        { type: 'system', subtype: 'init', session_id: '__SESSION_ID__', tools: [], model: 'opus' },
        ...Object.entries(writes).map(([file, content]) => ({
          fake: { write: { path: file, content } }
        })),
        {
          type: 'assistant',
          session_id: '__SESSION_ID__',
          parent_tool_use_id: null,
          message: { role: 'assistant', content: [{ type: 'text', text }] }
        },
        {
          type: 'result',
          subtype: 'success',
          session_id: '__SESSION_ID__',
          is_error: false,
          result: text,
          usage: { input_tokens: 1, output_tokens: 1 }
        }
      ]
      await writeFile(path, lines.map((line) => JSON.stringify(line)).join('\n'))
      return path
    },
    setRoutes,
    async calls() {
      const text = await readFile(logPath, 'utf8').catch(() => '')
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FakeCall)
    },
    flag(call, name) {
      const index = call.argv.indexOf(name)
      return index === -1 ? undefined : call.argv[index + 1]
    },
    async cleanup() {
      await rm(root, { recursive: true, force: true })
      await rm(scratch, { recursive: true, force: true })
    }
  }
}

export function sourceMd(id: string, extra: Record<string, unknown> = {}): string {
  const frontmatter = {
    title: id[0].toUpperCase() + id.slice(1),
    description: `${id} activity`,
    period: 'day',
    tools: [],
    ...extra
  }
  return `---\n${stringify(frontmatter)}---\nREAD:${id} Collect my ${id} activity.\n`
}

/** Git needs a name, and must not read my own config. */
export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}
