import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RunRef } from '@shared/pipeline'
import { fakeRunner, type RecordedCall } from '../terminal/testFixtures'
import { herdrTui, type TerminalDeps } from '../terminal'
import { InteractiveWatcher } from './interactive'
import { harness, SCHEDULE, type Harness } from './testHarness'

let h: Harness

beforeAll(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com')
  vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com')
})

afterEach(async () => {
  await h?.cleanup()
})

/** A fake herdr: one workspace, new tabs get pane w1:p2, and `pane get` answers from `pane.alive`. */
function fakeHerdr(pane = { alive: true }): TerminalDeps & { run: { calls: RecordedCall[] } } {
  const run = fakeRunner((call) => {
    const [group, action] = call.args
    if (group === 'workspace' && action === 'list') {
      return {
        stdout: JSON.stringify({
          result: { workspaces: [{ workspace_id: 'w1', label: 'routines' }] }
        })
      }
    }
    if (group === 'tab' && action === 'create') {
      return {
        stdout: JSON.stringify({
          result: { tab: { tab_id: 'w1:t2' }, root_pane: { pane_id: 'w1:p2' } }
        })
      }
    }
    if (group === 'pane' && action === 'get') return { exitCode: pane.alive ? 0 : 1 }
    return undefined
  })
  return {
    run,
    herdrPath: '/herdr',
    shell: '/bin/zsh',
    terminalApp: 'Ghostty',
    defaultWorkspace: 'routines',
    workspaceFolders: {}
  }
}

/** The arguments `claude` gets from the command typed into the pane. */
function claudeArgs(terminal: ReturnType<typeof fakeHerdr>): string[] {
  const call = terminal.run.calls.find((c) => c.args[0] === 'pane' && c.args[1] === 'run')
  if (!call) throw new Error('no pane run')
  const script = `claude() { for a in "$@"; do printf '%s\\0' "$a"; done; }; ${call.args[3]}`
  return execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).split('\0').slice(0, -1)
}

async function addEditor(h: Harness, step: Record<string, unknown>): Promise<void> {
  await h.put('routines/notes/edit.md', 'TASK:edit Fix my cells of the page.')
  await h.putRoutine('notes', {
    title: 'Notes',
    description: 'x',
    schedule: SCHEDULE,
    steps: [
      { id: 'edit', type: 'agent', prompt: 'edit.md', mode: 'interactive', ...step },
      { id: 'report', type: 'report' }
    ]
  })
}

function stepDir(h: Harness, ref: RunRef, stepId: string): string {
  return join(h.root, 'runs', ref.date, ref.routineId, ref.runId, stepId)
}

function watcher(terminal: TerminalDeps): InteractiveWatcher {
  return new InteractiveWatcher({
    steps: h.pipeline,
    terminal: herdrTui(terminal),
    timers: { setInterval: () => 1, clearInterval: () => undefined },
    intervalMs: 1000,
    watch: () => () => undefined
  })
}

describe('interactive agent steps', () => {
  it('opens a tab in auto mode for a step that can write, and finishes when its files are there', async () => {
    const terminal = fakeHerdr()
    h = await harness(() => ({ text: 'Done.' }), { terminal: herdrTui(terminal) })
    await addEditor(h, { write: true, browser: 'chrome' })

    const ref = await h.pipeline.startRun({ routineId: 'notes', trigger: 'manual' })
    let file = await h.settle(ref)

    expect(file.steps.edit).toMatchObject({
      state: 'running',
      interactive: { workspaceId: 'w1', tabId: 'w1:t2', paneId: 'w1:p2', tabLabel: 'Notes · edit' }
    })
    const dir = stepDir(h, ref, 'edit')
    const args = claudeArgs(terminal)
    expect(args).toEqual([
      '--session-id',
      file.steps.edit.sessionId,
      '--model',
      'opus',
      '--add-dir',
      dir,
      '--chrome',
      '--permission-mode',
      'auto',
      `Read ${join(dir, 'prompt.md')} and do it.`
    ])
    expect(h.calls).toHaveLength(0)
    await h.pipeline.focusStep(ref, 'edit')
    expect(terminal.run.calls.map((c) => c.args.join(' '))).toEqual(
      expect.arrayContaining(['workspace focus w1', 'tab focus w1:t2'])
    )

    const watch = watcher(terminal)
    await watch.check()
    expect((await h.settle(ref)).steps.edit.state).toBe('running')

    await writeFile(
      join(dir, 'changes.json'),
      JSON.stringify({ changes: [{ what: 'Edited my row', where: 'Confluence: Week 45' }] })
    )
    await writeFile(join(dir, 'output.md'), 'Edited.')
    await watch.check({ panes: false })
    file = await h.settle(ref)

    expect(file.steps.edit.state).toBe('done')
    expect(file.steps.report.state).toBe('waiting')
    expect((await h.pipeline.get(ref))?.report?.warnings).toEqual([
      'Step "edit" ran in an interactive session that could use any tool.'
    ])
  })

  it('gives a read-only step the guard and its tool list', async () => {
    const terminal = fakeHerdr()
    h = await harness(() => ({ text: 'Done.' }), { terminal: herdrTui(terminal) })
    await addEditor(h, { tools: ['mcp__atlassian__getPage'] })

    const ref = await h.pipeline.startRun({ routineId: 'notes', trigger: 'manual' })
    await h.settle(ref)

    const args = claudeArgs(terminal)
    expect(args).not.toContain('--permission-mode')
    const settings = args[args.indexOf('--settings') + 1]
    expect(settings).toContain('PreToolUse')
    expect(settings).toContain(`Write(${stepDir(h, ref, 'edit')})`)
    expect(args.slice(args.indexOf('--allowedTools') + 1)).toEqual(
      expect.arrayContaining(['Read', 'Bash', 'Write', 'mcp__atlassian__getPage'])
    )
    expect(args.indexOf('--allowedTools')).toBeGreaterThan(
      args.findIndex((a) => a.startsWith('Read '))
    )
  })

  it('fails the step when the tab is gone twice in a row', async () => {
    const pane = { alive: true }
    const terminal = fakeHerdr(pane)
    h = await harness(() => ({ text: 'Done.' }), { terminal: herdrTui(terminal) })
    await addEditor(h, { write: true })
    const ref = await h.pipeline.startRun({ routineId: 'notes', trigger: 'manual' })
    await h.settle(ref)

    pane.alive = false
    const watch = watcher(terminal)
    await watch.check()
    expect((await h.settle(ref)).steps.edit.state).toBe('running')
    await watch.check()
    const file = await h.settle(ref)

    expect(file.state).toBe('failed')
    expect(file.steps.edit.error).toBe(
      'The tab closed before the step wrote its output. The step did not write output.md.'
    )
  })

  it('keeps a step whose tab still exists after a restart, and fails one whose tab is gone', async () => {
    const pane = { alive: true }
    const terminal = fakeHerdr(pane)
    h = await harness(() => ({ text: 'Done.' }), { terminal: herdrTui(terminal) })
    await addEditor(h, { write: true })
    const ref = await h.pipeline.startRun({ routineId: 'notes', trigger: 'manual' })
    await h.settle(ref)

    await h.pipeline.recoverRuns()
    expect((await h.settle(ref)).steps.edit.state).toBe('running')

    pane.alive = false
    await h.pipeline.recoverRuns()
    expect((await h.settle(ref)).steps.edit.state).toBe('failed')
  })

  it('fails right away when herdr is not running', async () => {
    const terminal = fakeHerdr()
    terminal.run = fakeRunner(() => ({ exitCode: 1, stderr: 'not running' }))
    h = await harness(() => ({ text: 'Done.' }), { terminal: herdrTui(terminal) })
    await addEditor(h, { write: true })
    const ref = await h.pipeline.startRun({ routineId: 'notes', trigger: 'manual' })

    expect((await h.settle(ref)).steps.edit.error).toMatch(/^Start herdr first/)
  })
})

describe('a burst of file events', () => {
  it('shares one check, and a file written during a check still gets its own', async () => {
    const waiting: (() => void)[] = []
    const listInteractive = vi.fn(
      () => new Promise<never[]>((resolve) => waiting.push(() => resolve([])))
    )
    const watcher = new InteractiveWatcher({
      steps: { listInteractive } as never,
      terminal: {} as never,
      timers: { setInterval: () => 0, clearInterval: () => {} },
      intervalMs: 1000
    })
    const files = { panes: false }
    const burst = Array.from({ length: 50 }, () => watcher.check(files))
    await vi.waitFor(() => expect(waiting).toHaveLength(1))

    const later = watcher.check(files)
    waiting[0]?.()
    await Promise.all(burst)
    await vi.waitFor(() => expect(waiting).toHaveLength(2))
    waiting[1]?.()
    await later
    expect(listInteractive).toHaveBeenCalledTimes(2)
  })
})
