import { createContext, useContext } from 'react'
import type { RetroScope } from '@shared/builder'
import type { RunRef } from '@shared/pipeline'

/** What the builder edits: a routine or a source. No `id`: a new one. */
export interface BuilderOpen {
  kind: 'routine' | 'source'
  id?: string
  /** Opens on a chat that starts a retro of these runs of the routine. */
  retro?: RetroScope
}

/**
 * Every screen the app can show. Navigation is plain state in App: add a
 * route here, then render its screen in `App.tsx`.
 */
export type Route =
  /**
   * No `routineId`: the overview of all routines. `run` opens in the run pane,
   * on `stepId` when given (a run can wait at two steps at once).
   */
  | { id: 'today'; routineId?: string; run?: RunRef; stepId?: string }
  /** `run` opens in the read-only run pane. */
  | { id: 'board' }
  | { id: 'history'; run?: RunRef }
  | { id: 'routines' }
  | { id: 'sources' }
  | { id: 'settings' }
  /** The builder: a form, then a chat, for one routine or source. */
  | { id: 'builder'; target: BuilderOpen }

export type RouteId = Route['id']

/** The screens with a button in the icon rail. */
export type RailScreen = 'today' | 'board' | 'history' | 'routines' | 'sources' | 'settings'

/** Which rail button is lit for a route. The builder belongs to Routines or Sources. */
export function railScreenOf(route: Route): RailScreen {
  switch (route.id) {
    case 'builder':
      return route.target.kind === 'source' ? 'sources' : 'routines'
    default:
      return route.id
  }
}

export type Navigate = (route: Route) => void

export const NavigationContext = createContext<Navigate>(() => {})

/** Lets any screen move to another one, e.g. `navigate({ id: 'settings' })`. */
export function useNavigate(): Navigate {
  return useContext(NavigationContext)
}
