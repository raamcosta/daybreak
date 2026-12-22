import { watch, type FSWatcher } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CollectorStatus, IdeProject, IdeProjects } from '@shared/board'
import type { Collector, CollectorContext } from '../../types'
import { findRepoRoot, readBranch, repoRegistryFor, type RepoRegistry } from '../git'
import type { CollectorFactory } from '../index'
import { parseOpenProjects, productOf, recentProjectsFile } from './projects'

export { IDE_PRODUCTS, parseOpenProjects } from './projects'

/** The IDE writes the file in a few steps; read once they settle. */
export const IDE_SETTLE_MS = 500
/** A safety check, for a missed write or an IDE updated to a new settings folder. */
export const IDE_CHECK_MS = 2 * 60_000

export interface IdeCollectorOptions {
  /** The repos of open projects go here, so the git input watches their branches. */
  repos: RepoRegistry
  /** Folders holding the IDE settings folders. Unset: Google's and JetBrains' in Application Support. */
  roots?: string[]
  home?: string
  settleMs?: number
  checkMs?: number
}

interface Ide {
  bundleId: string
  app: string
  file: string
}

/**
 * Reads which projects Android Studio and the other JetBrains IDEs have open,
 * from their `recentProjects.xml`, and sends `ide/projects` on start and when
 * the list changes. The window title often names only the project
 * (`AcmeApp – Sync.kt`), not its folder, so this is how time in the
 * IDE finds its repo and branch. It only reads the IDE folders.
 *
 * When an IDE has several settings folders (one per version), the one with
 * the newest `recentProjects.xml` counts.
 */
export class IdeCollector implements Collector {
  readonly id = 'ide'
  readonly label = 'IDE projects'
  readonly mode = 'push' as const

  private ctx: CollectorContext | null = null
  private ides = new Map<string, Ide>()
  private readonly watchers = new Map<string, FSWatcher>()
  private readonly lastSent = new Map<string, string>()
  private readonly timers = new Map<string, unknown>()
  private checkTimer: unknown
  private lastEventAt: number | null = null
  private work: Promise<void> = Promise.resolve()

  constructor(private readonly options: IdeCollectorOptions) {}

  start(ctx: CollectorContext): void {
    this.ctx = ctx
    this.checkTimer = ctx.clock.setInterval(
      () => this.later(() => this.scan()),
      this.options.checkMs ?? IDE_CHECK_MS
    )
    this.later(() => this.scan())
  }

  stop(): void {
    const ctx = this.ctx
    this.ctx = null
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
    if (ctx) {
      ctx.clock.clearInterval(this.checkTimer)
      for (const timer of this.timers.values()) ctx.clock.clearTimeout(timer)
    }
    this.timers.clear()
  }

  status(): CollectorStatus {
    const names = [...this.ides.values()].map((ide) => ide.app)
    return {
      id: this.id,
      label: this.label,
      mode: this.mode,
      state: this.ctx ? 'live' : 'off',
      lastEventAt: this.lastEventAt,
      lastPollAt: null,
      message: names.length > 0 ? names.join(', ') : 'No JetBrains IDE found'
    }
  }

  /** Runs after the work before it, so reads never overlap. */
  private later(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch((error: unknown) => {
      this.ctx?.log.error('Could not read the IDE projects', error)
    })
  }

  /** Finds each IDE's newest settings folder, watches it, and reads it. */
  private async scan(): Promise<void> {
    if (!this.ctx) return
    const found = await findIdes(this.options.roots ?? defaultRoots(this.home()))
    if (!this.ctx) return
    const before = this.ides
    this.ides = found
    for (const [bundleId, ide] of before) {
      if (found.get(bundleId)?.file !== ide.file) this.unwatch(dirname(ide.file))
    }
    for (const ide of found.values()) {
      this.watchFolder(dirname(ide.file), ide.bundleId)
      await this.read(ide)
    }
    this.ctx?.statusChanged()
  }

  private watchFolder(folder: string, bundleId: string): void {
    if (this.watchers.has(folder)) return
    try {
      const watcher = watch(folder, (_event, name) => {
        if (name === null || name.startsWith('recentProjects')) this.scheduleRead(bundleId)
      })
      watcher.on('error', () => this.unwatch(folder))
      this.watchers.set(folder, watcher)
    } catch (error) {
      this.ctx?.log.warn(`Could not watch ${folder}`, error)
    }
  }

  private unwatch(folder: string): void {
    this.watchers.get(folder)?.close()
    this.watchers.delete(folder)
  }

  private scheduleRead(bundleId: string): void {
    const ctx = this.ctx
    if (!ctx) return
    ctx.clock.clearTimeout(this.timers.get(bundleId))
    const timer = ctx.clock.setTimeout(() => {
      this.timers.delete(bundleId)
      const ide = this.ides.get(bundleId)
      if (ide) this.later(() => this.read(ide))
    }, this.options.settleMs ?? IDE_SETTLE_MS)
    this.timers.set(bundleId, timer)
  }

  private async read(ide: Ide): Promise<void> {
    let xml: string
    try {
      xml = await readFile(ide.file, 'utf8')
    } catch {
      return
    }
    const projects: IdeProject[] = []
    for (const project of parseOpenProjects(xml, this.home())) {
      const repoPath = await findRepoRoot(project.path).catch(() => null)
      if (repoPath) this.options.repos.add(repoPath)
      const branch = repoPath ? await readBranch(repoPath).catch(() => null) : null
      projects.push({ ...project, repoPath, branch })
    }
    const payload: IdeProjects = { bundleId: ide.bundleId, app: ide.app, projects }
    const sig = JSON.stringify(payload)
    const ctx = this.ctx
    if (!ctx || this.lastSent.get(ide.bundleId) === sig) return
    this.lastSent.set(ide.bundleId, sig)
    this.lastEventAt = ctx.clock.now()
    ctx.emit({ source: 'ide', kind: 'projects', payload, keys: [] })
  }

  private home(): string {
    return this.options.home ?? homedir()
  }
}

function defaultRoots(home: string): string[] {
  const support = join(home, 'Library', 'Application Support')
  return [join(support, 'Google'), join(support, 'JetBrains')]
}

/** Per IDE, the settings folder whose `recentProjects.xml` was written last. */
async function findIdes(roots: string[]): Promise<Map<string, Ide>> {
  const newest = new Map<string, Ide & { mtime: number }>()
  for (const root of roots) {
    let names: string[]
    try {
      names = await readdir(root)
    } catch {
      continue
    }
    for (const name of names) {
      const folder = join(root, name)
      const product = productOf(folder)
      if (!product) continue
      const file = recentProjectsFile(folder)
      const mtime = await stat(file).then(
        (info) => info.mtimeMs,
        () => null
      )
      if (mtime === null) continue
      const known = newest.get(product.bundleId)
      if (!known || known.mtime < mtime) {
        newest.set(product.bundleId, { bundleId: product.bundleId, app: product.app, file, mtime })
      }
    }
  }
  const ides = new Map<string, Ide>()
  for (const { bundleId, app, file } of newest.values()) ides.set(bundleId, { bundleId, app, file })
  return ides
}

export const ideCollector: CollectorFactory = (env) =>
  new IdeCollector({ repos: repoRegistryFor(env) })
