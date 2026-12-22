import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RoutinesRepo } from '../routines'
import { RoutineDefinition } from '@shared/pipeline'
import { routineMarkdown } from './definitions'
import { sourceMd } from './testSupport'
import { CATALOG_FILE, listSkills, writeCatalog } from './catalog'
import { mcpLister, parseMcpList, type McpList } from './mcp'

const FAKE_CLAUDE = resolve('test/fake-claude/claude')

let root: string
let scratch: string
let repo: RoutinesRepo

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-catalog-')))
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-catalog-fake-')))
  repo = new RoutinesRepo({ root })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

async function put(base: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(base, path)), { recursive: true })
  await writeFile(join(base, path), content)
}

function lister(
  env: Record<string, string> = {},
  clock = { now: new Date(0) }
): () => Promise<McpList> {
  return mcpLister({
    claude: async () => ({ binary: FAKE_CLAUDE, env: { ...process.env, ...env } }),
    timeoutMs: 10_000,
    cacheMs: 60_000,
    now: () => clock.now
  })
}

describe('CATALOG.md', () => {
  it('lists sources with samples, routines by their steps, MCP servers, skills and blocks', async () => {
    await put(
      root,
      'sources/github/source.md',
      sourceMd('github', {
        reuse: 'period',
        tools: ['mcp__github__search'],
        icon: 'git-pull-request'
      })
    )
    await put(root, 'data/2026-11-03/github.md', 'old data')
    await put(root, 'data/2026-11-04/github.md', `# GitHub\n${'- line\n'.repeat(30)}`)
    await put(
      root,
      'routines/standup/routine.md',
      routineMarkdown(
        RoutineDefinition.parse({
          title: 'Standup',
          description: 'Posts my standup.',
          icon: 'megaphone',
          schedule: { days: ['mon', 'tue'], time: '09:00' },
          retro: 'weekly',
          steps: [
            {
              parallel: [
                { id: 'activity', type: 'source', sources: ['github'] },
                { id: 'count', type: 'script', run: 'count.sh' }
              ]
            },
            { id: 'draft', type: 'agent', prompt: 'draft.md', inputs: ['activity', 'count'] },
            { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
            {
              id: 'post',
              type: 'agent',
              prompt: 'post.md',
              write: true,
              mode: 'interactive',
              browser: 'chrome',
              inputs: ['approve']
            },
            { id: 'report', type: 'report', show: ['draft'], focus: 'What I posted' }
          ]
        })
      )
    )
    await put(
      root,
      'routines/invoices/routine.md',
      routineMarkdown(
        RoutineDefinition.parse({
          title: 'Invoices',
          description: 'Sends my invoices.',
          icon: 'unicorn',
          schedule: { monthDays: [1, 15], time: '08:00' },
          steps: [{ id: 'report', type: 'report' }]
        })
      )
    )
    await put(root, 'routines/broken/routine.md', 'no frontmatter')
    const skills = join(scratch, 'skills')
    await put(
      skills,
      'grill/SKILL.md',
      '---\nname: grill\ndescription: Grill me about a plan.\n---\n'
    )
    await put(skills, 'notes/README.md', 'not a skill')

    const text = await writeCatalog({ repo, mcpServers: lister(), skillsRoot: skills })

    expect(await readFile(join(root, CATALOG_FILE), 'utf8')).toBe(text)
    expect(text).toContain('### `github` — Github')
    expect(text).toContain('- Collects: one day, saved and shared by every routine')
    expect(text).toContain('Latest output (`data/2026-11-04/github.md`')
    expect(text).not.toContain('old data')
    expect(text).toContain('…')
    expect(text).toContain('### `standup` — Standup')
    expect(text).toContain('- Schedule: mon, tue at 09:00')
    expect(text).toContain('- Schedule: days 1, 15 of the month at 08:00')
    expect(text).toContain('- Retro: weekly')
    expect(text).toContain('- Icon: `git-pull-request`')
    expect(text).toContain('- Icon: `megaphone`')
    expect(text).toContain('- Icon: `unicorn` (not on the icon list, so it shows the default)')
    expect(text).toContain(
      [
        '  1. At the same time:',
        '     - `activity` (source `github`)',
        '     - `count` (script `count.sh`, read-only)',
        '  2. `draft` (agent `draft.md`, read-only) reads `activity`, `count`',
        '  3. `approve` (approve gate) reads `draft`',
        '  4. `post` (agent `post.md`, can write, interactive, with Chrome) reads `approve`',
        '  5. `report` (report, focus: What I posted) shows `draft`'
      ].join('\n')
    )
    expect(text).toContain('`broken`: missing YAML frontmatter')
    expect(text).toContain('**github** — ✓ Connected')
    expect(text).toContain('**claude.ai Slack** — ✓ Connected (`https://mcp.slack.com/mcp`)')
    expect(text).toContain('**grill** — Grill me about a plan.')
    expect(text).not.toContain('notes')
    expect(text).toContain('{ type: "tableRow"')
  })

  it('says so when there is nothing yet and the MCP list fails', async () => {
    const text = await writeCatalog({
      repo,
      mcpServers: lister({ FAKE_CLAUDE_EXIT_CODE: '1' }),
      skillsRoot: join(scratch, 'missing')
    })
    expect(text).toContain('_No sources yet._')
    expect(text).toContain('_No routines yet._')
    expect(text).toContain('_Could not list MCP servers:')
    expect(text).toContain('_No skills found')
  })
})

describe('MCP list', () => {
  it('caches a good answer for a while', async () => {
    const listPath = join(scratch, 'mcp.txt')
    await writeFile(listPath, 'one: cmd - ✓ Connected\n')
    const clock = { now: new Date(0) }
    const list = lister({ FAKE_CLAUDE_MCP_LIST: listPath }, clock)

    expect(await list()).toMatchObject({ ok: true, servers: [{ name: 'one' }] })
    await writeFile(listPath, 'two: cmd - ✓ Connected\n')
    expect(await list()).toMatchObject({ ok: true, servers: [{ name: 'one' }] })
    clock.now = new Date(61_000)
    expect(await list()).toMatchObject({ ok: true, servers: [{ name: 'two' }] })
  })

  it('does not cache a failure', async () => {
    const env = { FAKE_CLAUDE_EXIT_CODE: '1' }
    const list = lister(env)
    expect((await list()).ok).toBe(false)
    env.FAKE_CLAUDE_EXIT_CODE = '0'
    expect((await list()).ok).toBe(true)
  })

  it('reads server lines and skips the rest', () => {
    expect(
      parseMcpList('Checking MCP server health…\n\nfoo: npx foo - ✗ Failed to connect\n')
    ).toEqual([{ name: 'foo', target: 'npx foo', status: '✗ Failed to connect' }])
  })

  it('keeps colons in plugin server names', () => {
    expect(
      parseMcpList('plugin:slack:slack: https://mcp.slack.com/mcp (HTTP) - ✔ Connected\n')
    ).toEqual([
      {
        name: 'plugin:slack:slack',
        target: 'https://mcp.slack.com/mcp (HTTP)',
        status: '✔ Connected'
      }
    ])
  })
})

describe('skills', () => {
  it('uses the folder name when SKILL.md has no name', async () => {
    const skills = join(scratch, 'skills')
    await put(skills, 'tidy/SKILL.md', '---\ndescription: |\n  Tidy\n  things up.\n---\n')
    expect(await listSkills(skills)).toEqual([{ name: 'tidy', description: 'Tidy things up.' }])
  })
})
