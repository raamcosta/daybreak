import { join } from 'node:path'

/** Where the app's own files are: in the repo when developing, in Resources when packaged. */
export interface AppPaths {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
}

interface AppFile {
  /** From the project folder. */
  repo: string
  /** From the built app's Resources folder. */
  packed: string
  /** Made by the build, so a fresh checkout doesn't have it. */
  built?: true
}

/**
 * Every project file the built app needs besides its own code. A file that is not
 * packed works in dev and is missing from the built app, so a test checks each one
 * here against electron-builder.yml, and lint keeps other code from finding files
 * on its own.
 */
export const APP_FILES = {
  guard: { repo: 'resources/claude-guard.mjs', packed: 'claude-guard.mjs' },
  builderPrompt: { repo: 'resources/builder/builder.md', packed: 'builder/builder.md' },
  cli: { repo: 'resources/cli/daybreak', packed: 'cli/daybreak' },
  cliScript: { repo: 'resources/cli/daybreak.mjs', packed: 'cli/daybreak.mjs' },
  activityHelper: {
    repo: 'native/activity-helper/build/daybreak-activity-helper',
    packed: 'daybreak-activity-helper',
    built: true
  }
} as const satisfies Record<string, AppFile>

export type AppFileName = keyof typeof APP_FILES

/** Where one of the app's files is now. */
export function appFile(paths: AppPaths, name: AppFileName): string {
  const file = APP_FILES[name]
  return paths.isPackaged ? join(paths.resourcesPath, file.packed) : join(paths.appPath, file.repo)
}

/** A project file that only dev uses. Throws in the built app, which doesn't have it. */
export function devFile(paths: AppPaths, repo: string): string {
  if (paths.isPackaged) throw new Error(`${repo} is not in the built app; add it to APP_FILES`)
  return join(paths.appPath, repo)
}

export function electronPaths(app: { isPackaged: boolean; getAppPath(): string }): AppPaths {
  return {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  }
}
