import { execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export interface ProgramPathOptions {
  home?: string
  /** The app's own PATH. An app opened from Finder has a minimal one. */
  path?: string
  /** The login shell's PATH, asked only when the program is in neither place above. */
  loginPath?: () => string | undefined
  isExecutable?: (file: string) => boolean
}

/**
 * Where a herdr program is: `~/.local/bin/<name>` when it is there (where
 * herdr's own install puts it), else the first `<name>` on the app's PATH or
 * the login shell's PATH. Found nowhere: `~/.local/bin/<name>`, so the error
 * names where it was expected.
 */
export function programPath(name: string, options: ProgramPathOptions = {}): string {
  const usual = join(options.home ?? homedir(), '.local', 'bin', name)
  const isExecutable = options.isExecutable ?? executable
  if (isExecutable(usual)) return usual
  const onPath = (path: string | undefined): string | undefined =>
    (path ?? '')
      .split(delimiter)
      .filter(Boolean)
      .map((folder) => join(folder, name))
      .find(isExecutable)
  return (
    onPath(options.path ?? process.env.PATH) ??
    onPath((options.loginPath ?? loginShellPath)()) ??
    usual
  )
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

let cachedLoginPath: string | undefined

/** Asked once, and only when a program is not in the usual places. */
function loginShellPath(): string | undefined {
  if (cachedLoginPath !== undefined) return cachedLoginPath
  try {
    cachedLoginPath = execFileSync(process.env.SHELL || '/bin/zsh', ['-lc', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000
    })
      .trim()
      .split('\n')
      .pop()
  } catch {
    return undefined
  }
  return cachedLoginPath
}
