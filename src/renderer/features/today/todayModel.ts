import type { Routine } from '@shared/model'
import type { Run } from '@shared/pipeline'
import { runRows, type RunRow } from '@renderer/features/runs'
import { matchesFind } from '@renderer/lib/find'
import type { SidebarRoutine } from './TodaySidebar'

export function routineTitle(routines: Routine[], routineId: string): string {
  return routines.find((r) => r.id === routineId)?.definition.title ?? routineId
}

/** Today's rows, narrowed by the "Find…" text. */
export function todayRows(runs: Run[], find: string): RunRow[] {
  return runRows(runs).filter((row) =>
    matchesFind(find, row.run.routineTitle, row.label, row.detail)
  )
}

export function needsMe(row: RunRow): boolean {
  return row.kind === 'gate' || row.kind === 'report'
}

/**
 * Every routine, plus any that only a run still names. The one that ran last
 * comes first; routines that never ran come after, by title.
 */
export function sidebarRoutines(
  routines: Routine[],
  rows: RunRow[],
  byLastRun: readonly string[]
): SidebarRoutine[] {
  const rank = (id: string): number => {
    const index = byLastRun.indexOf(id)
    return index === -1 ? Infinity : index
  }
  const titles = new Map(routines.map((r) => [r.id, r.definition.title]))
  const icons = new Map(routines.map((r) => [r.id, r.definition.icon]))
  for (const row of rows) {
    if (!titles.has(row.run.ref.routineId)) titles.set(row.run.ref.routineId, row.run.routineTitle)
  }
  return [...titles.entries()]
    .map(([id, title]) => {
      const mine = rows.filter((row) => row.run.ref.routineId === id)
      return {
        id,
        title,
        icon: icons.get(id),
        waiting: mine.filter(needsMe).length,
        failing: mine.some((row) => row.kind === 'failed')
      }
    })
    .sort((a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title))
}
