import { join } from 'node:path'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

/** Where a day's note lives: `<folder>/<Month>/<DD-MM-YY>.md`, by local time. */
export function dailyNotePath(folder: string, at: Date): { monthFolder: string; filePath: string } {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const monthFolder = join(folder, MONTHS[at.getMonth()])
  const name = `${pad(at.getDate())}-${pad(at.getMonth() + 1)}-${pad(at.getFullYear() % 100)}.md`
  return { monthFolder, filePath: join(monthFolder, name) }
}

const GOALS_HEADING = /^#\s+daily goals\s*$/i
const NEXT_HEADING = /^#\s/
const TOP_BULLET = /^(?:[-*+]|\d+[.)])\s+(.*)$/
const TASK_BOX = /^\[[ xX]\]\s+/

/**
 * The goals in a note: the top-level bullets between `# Daily Goals` and the
 * next `# ` heading, without the bullet marker (or a task box, `[ ]`). Empty
 * bullets are left out. Empty when the note has no such section.
 */
export function parseGoals(text: string): string[] {
  return readGoals(text).goals
}

/** The goals, and the indented bullets under each (at any depth), by the goal's text. */
export function readGoals(text: string): { goals: string[]; points: Record<string, string[]> } {
  const goals: string[] = []
  const points: Record<string, string[]> = {}
  let inside = false
  let current: string | null = null
  for (const line of text.split(/\r?\n/)) {
    if (inside && NEXT_HEADING.test(line)) break
    if (GOALS_HEADING.test(line.trim())) {
      inside = true
      continue
    }
    if (!inside) continue
    const bullet = TOP_BULLET.exec(line)
    if (bullet) {
      const goal = bullet[1].replace(TASK_BOX, '').trim()
      current = goal || null
      if (goal) goals.push(goal)
      continue
    }
    const point = /^\s+/.test(line) ? TOP_BULLET.exec(line.trim()) : null
    const said = point?.[1].replace(TASK_BOX, '').trim()
    if (current && said) (points[current] ??= []).push(said)
  }
  return { goals, points }
}
