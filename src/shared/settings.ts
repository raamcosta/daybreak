import { z } from 'zod'

/** `tui`: herdr in a terminal. `app`: the Herdr desktop app. */
export const HerdrBackend = z.enum(['tui', 'app'])
export type HerdrBackend = z.infer<typeof HerdrBackend>

/** `<routines root>/.daybreak/settings.json` (git-ignored). Every field has a default. */
export const Settings = z.object({
  /** How many Claude runs the queue starts at once. */
  maxConcurrentRuns: z.number().int().min(1).max(8).default(2),
  /** For sources whose source.md sets no model. */
  sourceModel: z.string().trim().min(1).default('sonnet'),
  /** For plan, execute and retro runs of routines whose routine.md sets no model. */
  planModel: z.string().trim().min(1).default('opus'),
  openAtLogin: z.boolean().default(true),
  /** The macOS app that "Open in terminal" brings to the front. */
  terminalApp: z.string().trim().min(1).default('Ghostty'),
  /** For routines whose routine.md sets no herdrWorkspace, and for the builder. */
  herdrWorkspace: z.string().trim().min(1).default('routines'),
  /** herdr workspace → the folder its new tabs open in, e.g. `app` → `~/code/my-app`. */
  workspaceFolders: z.record(z.string(), z.string()).default({}),
  /** Which herdr the app drives and the Board listens to. */
  herdrBackend: HerdrBackend.default('tui'),
  /**
   * Folders that T3 Code owns, next to herdr: the Board listens to their
   * threads, and new Claude work there starts as a thread. Empty: no T3.
   */
  t3Projects: z.array(z.string().trim().min(1)).default([]),
  /** How long before an item's deadline to notify. */
  deadlineLeadMinutes: z.number().int().min(0).max(240).default(15)
})
export type Settings = z.infer<typeof Settings>

export const SettingsPatch = Settings.partial()
export type SettingsPatch = z.infer<typeof SettingsPatch>

export const DEFAULT_SETTINGS: Settings = Settings.parse({})
