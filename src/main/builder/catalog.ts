import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isMonthly, type LoadError } from '@shared/model'
import type { RoutineEntry, SourceEntry } from '@shared/builder'
import { isEntryIcon } from '@shared/icons'
import { isParallel, type Step } from '@shared/pipeline'
import { atomicWrite } from '../pipeline/files'
import { BLOCK_TYPES } from '../pipeline/prompts'
import { parseFrontmatter } from '../routines/frontmatter'
import type { RoutinesRepo } from '../routines'
import { readDefinitions } from './definitions'
import type { McpList } from './mcp'

export const CATALOG_FILE = 'CATALOG.md'

const SAMPLE_LINES = 12
const SAMPLE_CHARS = 1200
const SKILL_DESCRIPTION_CHARS = 300

export interface CatalogOptions {
  repo: Pick<RoutinesRepo, 'root' | 'latestData'>
  mcpServers: () => Promise<McpList>
  /** Usually `~/.claude/skills`. */
  skillsRoot: string
}

export interface Skill {
  name: string
  description: string
}

/** Writes `CATALOG.md` in the routines folder and returns its text. */
export async function writeCatalog(options: CatalogOptions): Promise<string> {
  const text = await renderCatalog(options)
  // A chat or a commit may read it meanwhile.
  await atomicWrite(join(options.repo.root, CATALOG_FILE), text)
  return text
}

export async function renderCatalog(options: CatalogOptions): Promise<string> {
  const { repo } = options
  const [{ sources, routines }, mcp, skills] = await Promise.all([
    readDefinitions(repo.root),
    options.mcpServers(),
    listSkills(options.skillsRoot)
  ])
  const sections = [
    `# Catalog

Made by Daybreak before each builder chat and after each save. Do not edit it.

Routines folder: \`${repo.root}\``,
    `## Sources\n\n${await sourcesSection(repo, sources.entries)}${errorsList(sources.errors)}`,
    `## Routines\n\n${routinesSection(routines.entries)}${errorsList(routines.errors)}`,
    `## MCP servers\n\n${mcpSection(mcp)}`,
    `## Skills\n\n${skillsSection(skills)}`,
    `## Standard blocks

The things a step writes for an approve gate (\`things.json\`) show these blocks. JSON shape, in TypeScript notation (\`?\` marks optional keys):

\`\`\`ts
${BLOCK_TYPES}
\`\`\`

- \`markdown\`: text I can edit, with a diff against \`original\` when given.
- \`form\`: labelled fields.
- \`tableRow\`: one row of a table (e.g. my row in a Confluence page), with changed cells marked.
- \`checklist\`: items to tick.
- \`links\`: "Open" buttons for URLs and files.`
  ]
  return `${sections.join('\n\n')}\n`
}

async function sourcesSection(
  repo: CatalogOptions['repo'],
  sources: SourceEntry[]
): Promise<string> {
  if (sources.length === 0) return '_No sources yet._'
  const parts: string[] = []
  for (const source of sources) {
    const { definition: d } = source
    const sample = await latestSample(repo, source.id)
    parts.push(
      [
        `### \`${source.id}\` — ${d.title}`,
        '',
        d.description,
        '',
        `- Collects: ${d.reuse === 'period' ? 'one day, saved and shared by every routine' : 'what is true now, on every run'}`,
        `- Kind: ${d.kind}`,
        `- Tools: ${d.tools.map((t) => `\`${t}\``).join(', ') || 'none'}`,
        `- Model: ${d.model ?? 'the app default'}`,
        `- Icon: ${iconText(d.icon)}`,
        '',
        sample
          ? `Latest output (\`${sample.path}\`, first lines):\n\n${fenced(sample.text, 'markdown')}`
          : '_No output yet._'
      ].join('\n')
    )
  }
  return parts.join('\n\n')
}

function routinesSection(routines: RoutineEntry[]): string {
  if (routines.length === 0) return '_No routines yet._'
  return routines
    .map((routine) => {
      const d = routine.definition
      const steps = d.steps.map((entry, index) =>
        isParallel(entry)
          ? `${index + 1}. At the same time:\n${entry.parallel.map((s) => `   - ${stepText(s)}`).join('\n')}`
          : `${index + 1}. ${stepText(entry)}`
      )
      return [
        `### \`${routine.id}\` — ${d.title}`,
        '',
        d.description,
        '',
        `- Schedule: ${
          isMonthly(d.schedule)
            ? `days ${d.schedule.monthDays.join(', ')} of the month`
            : d.schedule.days.join(', ')
        } at ${d.schedule.time}`,
        `- Model: ${d.model ?? 'the app default'}`,
        `- Icon: ${iconText(d.icon)}`,
        `- Retro: ${d.retro}${d.paused ? '\n- Paused' : ''}`,
        '- Steps:',
        '',
        ...steps.map((line) => line.replace(/^/gm, '  '))
      ].join('\n')
    })
    .join('\n\n')
}

/** One line about a step, e.g. "`analyse` (agent `analyse.md`, read-only) reads `github`". */
export function stepText(step: Step): string {
  const code = (ids: string[]): string => ids.map((id) => `\`${id}\``).join(', ')
  const reads = step.inputs.length > 0 ? ` reads ${code(step.inputs)}` : ''
  switch (step.type) {
    case 'source':
      return `\`${step.id}\` (source ${code(step.sources)})${reads}`
    case 'agent': {
      const extras = [
        step.write ? 'can write' : 'read-only',
        step.mode === 'interactive' ? 'interactive' : undefined,
        step.browser === 'chrome' ? 'with Chrome' : undefined,
        step.model ? `model ${step.model}` : undefined,
        step.tools.length > 0 ? `extra tools ${code(step.tools)}` : undefined
      ].filter((extra) => extra !== undefined)
      return `\`${step.id}\` (agent \`${step.prompt}\`, ${extras.join(', ')})${reads}`
    }
    case 'script':
      return `\`${step.id}\` (script \`${step.run}\`, ${step.write ? 'can write' : 'read-only'})${reads}`
    case 'human':
      return `\`${step.id}\` (approve gate)${reads}`
    case 'report': {
      const shows = step.show.length > 0 ? ` shows ${code(step.show)}` : ''
      const focus = step.focus ? `, focus: ${step.focus.replace(/\s+/g, ' ')}` : ''
      return `\`${step.id}\` (report${focus})${shows}`
    }
  }
}

function iconText(icon: string | undefined): string {
  if (!icon) return 'none yet'
  return isEntryIcon(icon)
    ? `\`${icon}\``
    : `\`${icon}\` (not on the icon list, so it shows the default)`
}

function mcpSection(mcp: McpList): string {
  if (!mcp.ok) {
    return `_Could not list MCP servers: ${mcp.error}._ Look at the tools you have instead.`
  }
  const intro =
    'From `claude mcp list`. Tool names look like `mcp__<server>__<tool>`; check the exact names in your own tool list.'
  if (mcp.servers.length === 0) {
    return mcp.raw.trim() ? `${intro}\n\n${fenced(mcp.raw.trim(), 'text')}` : '_None connected._'
  }
  const rows = mcp.servers.map((s) => `- **${s.name}** — ${s.status} (\`${s.target}\`)`)
  return `${intro}\n\n${rows.join('\n')}`
}

function skillsSection(skills: Skill[]): string {
  if (skills.length === 0) return '_No skills found in ~/.claude/skills._'
  return skills.map((s) => `- **${s.name}** — ${s.description}`).join('\n')
}

function errorsList(errors: LoadError[]): string {
  if (errors.length === 0) return ''
  const rows = errors.map((e) => `- \`${e.id}\`: ${e.error.replace(/\n/g, ' ')}`)
  return `\n\nCould not be read (fix or remove them):\n\n${rows.join('\n')}`
}

/** User skills: the frontmatter of `<root>/<name>/SKILL.md`. Unreadable ones are skipped. */
export async function listSkills(root: string): Promise<Skill[]> {
  let names: string[]
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
  const skills: Skill[] = []
  for (const name of names) {
    try {
      const { data } = parseFrontmatter(await readFile(join(root, name, 'SKILL.md'), 'utf8'))
      const meta = (data ?? {}) as { name?: unknown; description?: unknown }
      const description = typeof meta.description === 'string' ? meta.description.trim() : ''
      skills.push({
        name: typeof meta.name === 'string' ? meta.name : name,
        description: truncate(description.replace(/\s+/g, ' '), SKILL_DESCRIPTION_CHARS)
      })
    } catch {
      // a folder without a readable SKILL.md is not a skill
    }
  }
  return skills
}

async function latestSample(
  repo: CatalogOptions['repo'],
  sourceId: string
): Promise<{ path: string; text: string } | undefined> {
  const latest = await repo.latestData(sourceId)
  if (!latest) return undefined
  const lines = latest.content.trim().split('\n')
  let text = truncate(lines.slice(0, SAMPLE_LINES).join('\n'), SAMPLE_CHARS)
  if (lines.length > SAMPLE_LINES && !text.endsWith('…')) text += '\n…'
  return { path: `data/${latest.period}/${sourceId}.md`, text }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function fenced(text: string, lang: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  return `${fence}${lang}\n${text}\n${fence}`
}
