import { execFile } from 'node:child_process'

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface RunOptions {
  /** Kills the program after this long. Default: 15 s. */
  timeoutMs?: number
}

/** Runs one program with an argument list, never through a shell. Resolves even when the program fails. */
export type CommandRunner = (
  command: string,
  args: string[],
  options?: RunOptions
) => Promise<CommandResult>

const DEFAULT_TIMEOUT_MS = 15_000

const COMMAND_NOT_FOUND = 127

export const execFileRunner: CommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    const timeout = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    execFile(command, args, { timeout }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ exitCode: 0, stdout, stderr })
        return
      }
      const exitCode = typeof error.code === 'number' ? error.code : COMMAND_NOT_FOUND
      resolve({ exitCode, stdout, stderr: stderr || error.message })
    })
  })
