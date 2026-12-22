import { describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcMainLike } from '../ipc'
import type { StepTerminalTarget } from '../pipeline/pipeline'
import { herdrTui } from './herdrTui'
import { registerTerminalIpc } from './ipc'
import { fakeRunner } from './testFixtures'

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const ref = { date: '2026-11-06', routineId: 'nightly-ci', runId: '0930-a1b2' }

function setUp(target: Partial<StepTerminalTarget> = {}): {
  run: ReturnType<typeof fakeRunner>
  invoke(channel: string, ...args: unknown[]): unknown
} {
  const listeners = new Map<string, Listener>()
  const ipcMain: IpcMainLike = { handle: (channel, listener) => listeners.set(channel, listener) }
  const run = fakeRunner((call) =>
    call.args[0] === 'workspace' && call.args[1] === 'create'
      ? {
          stdout: JSON.stringify({
            result: {
              workspace: { workspace_id: 'w5' },
              tab: { tab_id: 'w5:t1' },
              root_pane: { pane_id: 'w5:p1' }
            }
          })
        }
      : call.args[0] === 'workspace' && call.args[1] === 'list'
        ? { stdout: JSON.stringify({ result: { workspaces: [] } }) }
        : undefined
  )
  registerTerminalIpc(ipcMain, {
    terminal: herdrTui({
      run,
      herdrPath: '/herdr',
      shell: '/bin/zsh',
      terminalApp: 'Ghostty',
      defaultWorkspace: 'routines',
      workspaceFolders: { app: '/app' }
    }),
    routinesRoot: '/routines',
    stepTarget: async (_ref, stepId) => ({
      tabName: `Nightly CI · ${stepId}`,
      firstMessage: 'Help me with it.',
      ...target
    })
  })
  return {
    run,
    invoke(channel, ...args) {
      const listener = listeners.get(channel)
      if (!listener) throw new Error(`No handler for ${channel}`)
      return listener({} as IpcMainInvokeEvent, ...args)
    }
  }
}

describe('terminal IPC', () => {
  it('opens a builder session in the routines workspace', async () => {
    const { run, invoke } = setUp()

    await invoke('terminal:open', { kind: 'builder', cwd: '/routines', sessionId: 'b-1' })

    const create = run.calls.find((c) => c.args[1] === 'create')
    expect(create?.args).toEqual([
      'workspace',
      'create',
      '--label',
      'routines',
      '--cwd',
      '/routines',
      '--no-focus'
    ])
  })

  it('resumes a step session where it ran, in the routine workspace and tab', async () => {
    const { run, invoke } = setUp({
      herdrWorkspace: 'app',
      tabName: 'nightly ci',
      cwd: '/routines',
      sessionId: '0b4e6a3c-1f2d-4e5a-9b8c-7d6e5f4a3b2c'
    })

    await invoke('terminal:open', { kind: 'step', ref, stepId: 'analyse' })

    const create = run.calls.find((c) => c.args[1] === 'create')
    expect(create?.args).toEqual([
      'workspace',
      'create',
      '--label',
      'app',
      '--cwd',
      '/app',
      '--no-focus'
    ])
    const typed = run.calls.map((c) => c.args.join(' ')).join('\n')
    expect(typed).toContain(
      "cd '/routines' && claude --resume 0b4e6a3c-1f2d-4e5a-9b8c-7d6e5f4a3b2c --add-dir '/app'"
    )
  })

  it('starts a new session in the routines folder for a step with no session', async () => {
    const { run, invoke } = setUp()

    await invoke('terminal:open', { kind: 'step', ref, stepId: 'collect' })

    const create = run.calls.find((c) => c.args[1] === 'create')
    expect(create?.args).toEqual([
      'workspace',
      'create',
      '--label',
      'routines',
      '--cwd',
      '/routines',
      '--no-focus'
    ])
    const typed = run.calls.map((c) => c.args.join(' ')).join('\n')
    expect(typed).toContain("claude 'Help me with it.'")
    expect(typed).not.toContain('--resume')
  })
})
