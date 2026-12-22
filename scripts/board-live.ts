// Runs the Board headless with its real inputs and engine, to debug them. See docs/board-design.md.
//
//   npm run board:live -- [--minutes 10] [--claude [--reasoner-only] [--reasoner-runs 3]] [--active]
//                         [--dir /tmp/x] [--settings '{...}'] [--herdr tui|app]

import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { LANES, boardDay, type BoardSnapshot, type Card } from '@shared/board'
import { HerdrBackend } from '@shared/settings'
import {
  BoardStore,
  boardEngine,
  createBoard,
  defaultCollectors,
  herdrBackendLink,
  type PowerSource
} from '../src/main/board'
import { createPollHost, type PollHost } from '../src/main/board/collectors/poller'
import { guardScriptPath } from '../src/main/claude'
import { locateClaude, once } from '../src/main/pipeline'

const SUMMARY_MS = 30_000

const { values } = parseArgs({
  options: {
    minutes: { type: 'string', default: '10' },
    claude: { type: 'boolean', default: false },
    'reasoner-only': { type: 'boolean', default: false },
    active: { type: 'boolean', default: false },
    dir: { type: 'string' },
    settings: { type: 'string' },
    'reasoner-runs': { type: 'string', default: '3' },
    herdr: { type: 'string', default: 'tui' }
  }
})

// Built into out/board-live/, so the repo is two folders up.
const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dataDir = values.dir ?? mkdtempSync(join(tmpdir(), 'daybreak-board-live-'))
const paths = { isPackaged: false, resourcesPath: join(appPath, 'resources'), appPath }

if (values.settings) {
  const store = BoardStore.open(dataDir, () => Date.now())
  store.updateSettings(JSON.parse(values.settings))
  store.close()
}

/** Without Electron there are no lock or sleep events; idle time comes from `ioreg`. */
const power: PowerSource = {
  on: () => undefined,
  removeListener: () => undefined,
  getSystemIdleTime: () => (values.active ? 0 : macIdleSeconds())
}

function macIdleSeconds(): number {
  const out = execFileSync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { encoding: 'utf8' })
  const ns = /"HIDIdleTime" = (\d+)/.exec(out)?.[1]
  return ns ? Number(ns) / 1e9 : 0
}

const polls = createPollHost()
let reasonerPolls: PollHost = polls
if (values.claude) {
  const deps = {
    environment: once(() =>
      locateClaude({
        shell: process.env.SHELL || '/bin/zsh',
        baseEnv: process.env,
        timeoutMs: 15_000
      })
    ),
    guard: { nodePath: process.execPath, scriptPath: guardScriptPath(paths) },
    usageLimitUntil: () => null
  }
  // Without the app's link, the Slack and Jira polls skip.
  if (!values['reasoner-only']) polls.connect(deps)
  // A cap on real reasoner runs: once used up, it looks like the app never connected.
  let runsLeft = Number(values['reasoner-runs'])
  reasonerPolls = {
    slot: polls.slot,
    recordRun: (record) => polls.recordRun(record),
    onRun: (listener) => polls.onRun(listener),
    connected: () =>
      runsLeft > 0
        ? {
            ...deps,
            environment: () => {
              runsLeft--
              return deps.environment()
            }
          }
        : null
  }
}

const herdrBackend = herdrBackendLink(HerdrBackend.parse(values.herdr))

const board = createBoard({
  ipc: { handle: () => undefined },
  push: () => undefined,
  dataDir,
  power,
  collectors: defaultCollectors({ dataDir, app: paths, polls, herdrBackend }),
  polls,
  engine: boardEngine({
    ...(values.claude ? { reasoner: { polls: reasonerPolls } } : {}),
    herdrBackend: () => herdrBackend.current()
  })
})

const startedAt = Date.now()

function summary(): void {
  const snap = board.snapshot(localDay())
  const lines = [
    `--- ${new Date().toLocaleTimeString()} (${Math.round((Date.now() - startedAt) / 1000)} s) · ${snap.health.state} · ${snap.activity.state}`
  ]
  for (const c of snap.collectors)
    lines.push(`  ${c.id.padEnd(7)} ${c.state.padEnd(11)} ${c.message ?? ''}`)
  lines.push(`  events: ${eventCounts()}`)
  const open = snap.spans.filter((span) => span.end === null)
  lines.push(`  open spans: ${open.map((s) => `${s.kind} "${s.label}"`).join(' | ') || 'none'}`)
  lines.push(
    `  now: ${snap.now ? `"${snap.now.label}" since ${time(snap.now.since)} card=${snap.now.cardId ? title(snap, snap.now.cardId) : '-'}` : 'none'}`
  )
  for (const [place, cards] of byPlace(snap)) {
    lines.push(`  ${place} (${cards.length})`)
    for (const card of cards) {
      const last = snap.trail.filter((t) => t.cardId === card.id).at(-1)
      lines.push(
        `    - ${card.title}${card.isAsk ? ' [ask]' : ''} · ${last ? `${last.actor}: ${last.text}` : ''}`
      )
    }
  }
  if (snap.reasoner) lines.push(`  reasoner: ${time(snap.reasoner.at)} ${snap.reasoner.message}`)
  console.log(lines.join('\n'))
}

function byPlace(snap: BoardSnapshot): [string, Card[]][] {
  const places = ['today', ...LANES, 'done']
  return places
    .map((place): [string, Card[]] => [
      place,
      snap.cards.filter(
        (card) => (card.column === 'in_progress' ? card.lane : card.column) === place
      )
    ])
    .filter(([, cards]) => cards.length > 0)
}

let db: DatabaseSync | null = null
function eventCounts(): string {
  db ??= new DatabaseSync(join(dataDir, 'board.db'), { readOnly: true })
  const rows = db
    .prepare('SELECT source, kind, COUNT(*) AS n FROM events GROUP BY source, kind ORDER BY source')
    .all() as { source: string; kind: string; n: number }[]
  return rows.map((row) => `${row.source}/${row.kind}=${row.n}`).join(' ') || 'none'
}

const title = (snap: BoardSnapshot, id: string): string =>
  snap.cards.find((card) => card.id === id)?.title ?? id
const time = (ms: number): string => new Date(ms).toLocaleTimeString()
const localDay = (): string => boardDay(Date.now())

process.on('unhandledRejection', (reason) => console.error('UNHANDLED REJECTION', reason))

let stopping = false
async function stop(): Promise<void> {
  if (stopping) return
  stopping = true
  clearInterval(ticker)
  clearTimeout(deadline)
  summary()
  writeFileSync(join(dataDir, 'snapshot.json'), JSON.stringify(board.snapshot(localDay()), null, 2))
  db?.close()
  await board.stop()
  console.log(`Stopped. Data and snapshot.json in ${dataDir}`)
  // Should exit on its own now; if something still holds the process, say what.
  setTimeout(() => {
    const handles = (process as unknown as { _getActiveHandles(): object[] })._getActiveHandles()
    console.error(
      `Still alive 5 s after stop(): ${handles.map((h) => h.constructor.name).join(', ')}`
    )
    process.exit(1)
  }, 5_000).unref()
}

console.log(`Board data folder: ${dataDir} (day ${localDay()})`)
const ticker = setInterval(summary, SUMMARY_MS)
const deadline = setTimeout(() => void stop(), Number(values.minutes) * 60_000)
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
await board.start()
summary()
