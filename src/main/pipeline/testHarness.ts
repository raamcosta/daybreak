import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import type { RunFile, RunRef } from '@shared/pipeline'
import {
  buildClaudeArgs,
  guardScriptPath,
  type ClaudeRun,
  type ClaudeRunOptions,
  type ClaudeRunOutcome,
  type GuardLocation
} from '../claude'
import { RoutinesRepo } from '../routines'
import { Pipeline, type FailedStep, type PipelineOptions, type WaitingStep } from './pipeline'

/** One headless Claude run the engine started. No real `claude` ever runs in tests. */
export interface FakeCall {
  options: ClaudeRunOptions
  /** The CLI arguments the real runner would pass. */
  args: string[]
  prompt: string
  /** The step folder named in the prompt's output contract, if any. */
  stepDir?: string
}

export interface FakeReply {
  status?: 'success' | 'error' | 'usage-limit'
  text?: string
  error?: string
  /** Files to write first: relative paths go in the step folder. */
  files?: Record<string, string>
}

export type Responder = (call: FakeCall) => FakeReply | Promise<FakeReply>

export interface Harness {
  root: string
  repo: RoutinesRepo
  pipeline: Pipeline
  guard: GuardLocation
  clock: { now: Date }
  calls: FakeCall[]
  waiting: WaitingStep[]
  failed: FailedStep[]
  put(path: string, content: string): Promise<void>
  /** Writes `routines/<id>/routine.md` from a frontmatter object. */
  putRoutine(id: string, frontmatter: Record<string, unknown>): Promise<void>
  /** Waits until nothing runs in this process, then reads run.json. */
  settle(ref: RunRef): Promise<RunFile>
  flag(call: FakeCall, name: string): string | undefined
  cleanup(): Promise<void>
}

export async function harness(
  respond: Responder,
  options: Partial<Omit<PipelineOptions, 'repo' | 'guard' | 'startClaude'>> = {}
): Promise<Harness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-pipeline-')))
  const clock = { now: new Date('2026-11-05T08:00:00.000Z') }
  const repo = new RoutinesRepo({ root, now: () => clock.now })
  await repo.ensure()
  const guard: GuardLocation = {
    nodePath: process.execPath,
    scriptPath: guardScriptPath({ isPackaged: false, resourcesPath: '', appPath: resolve('.') })
  }
  const calls: FakeCall[] = []
  const pipeline = new Pipeline({
    repo,
    guard,
    // Scripts get this environment; there is no real `claude` behind it.
    claude: async () => ({ binary: '/nonexistent/claude', env: { ...process.env } }),
    maxConcurrent: 2,
    defaultBackoffMs: 100,
    runTimeoutMs: 20_000,
    scriptTimeoutMs: 10_000,
    awake: {
      after: (ms, callback) => {
        const timer = setTimeout(callback, ms)
        return () => clearTimeout(timer)
      }
    },
    now: () => clock.now,
    startClaude: (runOptions) => fakeRun(runOptions, calls, respond),
    ...options
  })
  const waiting: WaitingStep[] = []
  pipeline.onWaiting((step) => waiting.push(step))
  const failed: FailedStep[] = []
  pipeline.onFailed((step) => failed.push(step))

  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }

  return {
    root,
    repo,
    pipeline,
    guard,
    clock,
    calls,
    waiting,
    failed,
    put,
    putRoutine: (id, frontmatter) =>
      put(`routines/${id}/routine.md`, `---\n${stringify(frontmatter)}---\nThe ${id} routine.\n`),
    async settle(ref) {
      await pipeline.idle()
      const text = await readFile(
        join(root, 'runs', ref.date, ref.routineId, ref.runId, 'run.json'),
        'utf8'
      )
      return JSON.parse(text) as RunFile
    },
    flag(call, name) {
      const index = call.args.indexOf(name)
      return index === -1 ? undefined : call.args[index + 1]
    },
    async cleanup() {
      await pipeline.idle()
      pipeline.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }
}

export function sourceMd(options: {
  title: string
  tools?: string[]
  prompt: string
  reuse?: 'period' | 'never'
  kind?: 'prompt' | 'script'
}): string {
  return `---
title: ${options.title}
description: ${options.title} activity
reuse: ${options.reuse ?? 'never'}
tools: ${JSON.stringify(options.tools ?? [])}
kind: ${options.kind ?? 'prompt'}
---
${options.prompt}
`
}

/** Writes an executable script into the routines folder. */
export async function putScript(h: Harness, path: string, body: string): Promise<void> {
  await h.put(path, `#!/bin/sh\n${body}\n`)
  await chmod(join(h.root, path), 0o755)
}

export const SCHEDULE = { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '08:00' }

const OUTPUT_PATH = /`([^`]+)\/output\.md`/

function fakeRun(options: ClaudeRunOptions, calls: FakeCall[], respond: Responder): ClaudeRun {
  const call: FakeCall = {
    options,
    args: buildClaudeArgs(options),
    prompt: options.prompt,
    stepDir: OUTPUT_PATH.exec(options.prompt)?.[1]
  }
  calls.push(call)
  const done = (async (): Promise<ClaudeRunOutcome> => {
    const reply = await respond(call)
    for (const [path, content] of Object.entries(reply.files ?? {})) {
      const target = isAbsolute(path) ? path : join(call.stepDir ?? options.cwd, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
    }
    const status = reply.status ?? 'success'
    return {
      status,
      sessionId: options.session?.id,
      text: reply.text,
      exitCode: status === 'success' ? 0 : 1,
      signal: null,
      stderr: '',
      error: reply.error,
      usageLimit: status === 'usage-limit' ? { evidence: 'limit reached' } : undefined
    }
  })()
  return {
    args: call.args,
    events: async function* () {
      yield* []
    },
    onEvent: () => () => undefined,
    done,
    cancel: () => undefined
  }
}
