import { execFile } from 'node:child_process'

export interface CommandResult {
  stdout: string
  stderr: string
  /** null when the program could not start or was killed. */
  code: number | null
}

/** Runs a program with arguments (no shell). Injected so tests can fake `gh`. */
export type CommandRunner = (
  program: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number }
) => Promise<CommandResult>

export const execCommand: CommandRunner = (program, args, options) =>
  new Promise((resolve) => {
    execFile(
      program,
      args,
      { env: options.env, timeout: options.timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
        resolve({ stdout: String(stdout), stderr: String(stderr || (error?.message ?? '')), code })
      }
    )
  })
