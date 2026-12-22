import { createContext, useContext } from 'react'
import type { Routine } from '@shared/model'

/**
 * Each routine's icon by routine id, from the routines as they are now. A run
 * keeps the routine as it was when it started, but the icon should follow my
 * latest pick, also for old runs.
 */
export const RoutineIconsContext = createContext<ReadonlyMap<string, string>>(new Map())

export function routineIcons(routines: Routine[]): ReadonlyMap<string, string> {
  return new Map(
    routines.flatMap((r) => (r.definition.icon ? [[r.id, r.definition.icon] as const] : []))
  )
}

export function useRoutineIcon(routineId: string): string | undefined {
  return useContext(RoutineIconsContext).get(routineId)
}
