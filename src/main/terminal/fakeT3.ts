import type { CommandResult, CommandRunner } from './commandRunner'
import type { T3Thread } from './t3Cli'

export const FAKE_T3_PATH = '/fake/t3'

/**
 * `t3` and `open` for tests: threads per project folder, as T3 Code would
 * list them. `down` makes every call fail, as when T3 Code isn't running.
 */
export class FakeT3 {
  readonly threads = new Map<string, T3Thread[]>()
  readonly calls: string[][] = []
  /** What `t3 thread configure --json` answers, by thread id. */
  readonly configs = new Map<string, { instanceId: string; model: string }>()
  down = false
  private started = 0

  add(folder: string, thread: Partial<T3Thread> & { threadId: string }): T3Thread {
    const full: T3Thread = {
      projectId: 'proj1',
      title: thread.threadId,
      link: `https://app.t3.codes/threads/env1/${encodeURIComponent(thread.threadId)}`,
      status: 'idle',
      settled: false,
      waitingForInput: false,
      group: null,
      ...thread
    }
    this.threads.set(folder, [full, ...(this.threads.get(folder) ?? [])])
    return full
  }

  update(threadId: string, change: Partial<T3Thread>): void {
    for (const [folder, list] of this.threads) {
      this.threads.set(
        folder,
        list.map((thread) => (thread.threadId === threadId ? { ...thread, ...change } : thread))
      )
    }
  }

  readonly run: CommandRunner = async (command, args) => {
    this.calls.push([command, ...args])
    if (command === 'open') return ok('')
    if (command !== FAKE_T3_PATH) return fail(`unknown command ${command}`)
    if (this.down) return fail('Could not reach the T3 Code server')
    const [group, verb, ...rest] = args
    if (group !== 'thread') return fail('unknown')
    if (verb === 'list') {
      const folder = rest[rest.indexOf('--project') + 1]
      return ok(JSON.stringify(this.threads.get(folder) ?? []))
    }
    if (verb === 'configure') {
      const config = this.configs.get(rest[0])
      return config ? ok(JSON.stringify(config)) : fail('no such thread')
    }
    if (verb === 'start') {
      const [folder, message] = rest
      const title = rest[rest.indexOf('--title') + 1] ?? message
      const threadId = `mcp:new-${++this.started}`
      this.add(folder, { threadId, title, status: 'running' })
      return ok(JSON.stringify(threadId))
    }
    return fail(`unknown verb ${verb}`)
  }
}

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function fail(stderr: string): CommandResult {
  return { exitCode: 1, stdout: '', stderr }
}
