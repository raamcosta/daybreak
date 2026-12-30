import type { AppPaths } from '../../appFiles'
import type { Collector } from '../types'
import { calendarCollector } from './calendar'
import { chromeCollector } from './chrome'
import { claudeSessionsCollector } from './claude'
import { githubCollector } from './github'
import { jiraCollector } from './jira'
import { macCollector } from './mac'
import type { PollHost } from './poller'
import { slackCollector } from './slack'
import { gitCollector } from './git'
import { herdrCollector, type HerdrBackendSource } from './herdr'
import { ideCollector } from './ide'
import { journalCollector } from './journal'
import { t3Collector } from './t3'

/** What a collector may need from the app when it is made. */
export interface CollectorEnv {
  /** The Board's data folder, e.g. for a collector's own small files. */
  dataDir: string
  /** Where the app's own files are, e.g. to find a bundled helper program. */
  app: AppPaths
  /** What the polled inputs share (the Claude poll slot) and need from the app. Unset: they don't poll Claude. */
  polls?: PollHost
  /** Which herdr to listen to. Unset: herdr in a terminal. */
  herdrBackend?: HerdrBackendSource
  /** The folders T3 Code owns. Unset: none, so T3 Code isn't listened to. */
  t3Projects?: { current(): string[] }
  /** Where the Claude session of each T3 thread is written, one file per thread. */
  t3SessionsDir?: string
}

export type CollectorFactory = (env: CollectorEnv) => Collector

/**
 * Every input the app runs. To add one, make `collectors/<name>/index.ts`
 * export a `CollectorFactory`, and add one line here.
 */
export const collectorFactories: CollectorFactory[] = [
  chromeCollector,
  macCollector,
  githubCollector,
  slackCollector,
  jiraCollector,
  herdrCollector,
  t3Collector,
  gitCollector,
  journalCollector,
  claudeSessionsCollector,
  ideCollector,
  calendarCollector
]

export function defaultCollectors(env: CollectorEnv): Collector[] {
  return collectorFactories.map((make) => make(env))
}
