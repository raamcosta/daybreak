import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** A folder from the settings as a full path: a leading `~` is my home folder. */
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return resolve(path)
}
