import { useCallback, useEffect, useRef, useState } from 'react'
import type { LoadError, Routine } from '@shared/model'
import type { Run, RunState } from '@shared/pipeline'
import type { RunsStatus } from '@shared/runs'

/** Runs that belong in Today: they wait for me, failed, or are going on now. */
export const TODAY_STATES: RunState[] = ['waiting', 'failed', 'running']

export interface TodayData {
  /** False until the first load finished. */
  loaded: boolean
  routines: Routine[]
  routineErrors: LoadError[]
  /** Newest first. */
  runs: Run[]
  /** Routine ids, the one that ran last first. Empty until loaded. */
  routinesByLastRun: string[]
  queue?: RunsStatus
  reload: () => Promise<void>
}

/** Routines, open runs and the run queue, kept live through main's events. */
export function useTodayData(): TodayData {
  const [loaded, setLoaded] = useState(false)
  const [routines, setRoutines] = useState<Routine[]>([])
  const [routineErrors, setRoutineErrors] = useState<LoadError[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [routinesByLastRun, setRoutinesByLastRun] = useState<string[]>([])
  const [queue, setQueue] = useState<RunsStatus>()
  const generation = useRef(0)

  const reload = useCallback((): Promise<void> => {
    const mine = ++generation.current
    // Only the sidebar's order: without it the list is by title, so it does not hold up Today.
    window.daybreak.invoke('pipeline:routinesByLastRun').then(
      (order) => {
        if (mine === generation.current) setRoutinesByLastRun(order)
      },
      (error: unknown) => console.error('Could not load the last runs', error)
    )
    return Promise.all([
      window.daybreak.invoke('routines:list'),
      window.daybreak.invoke('pipeline:list', { states: TODAY_STATES })
    ]).then(
      ([loadedRoutines, loadedRuns]) => {
        // An older reload that answers late must not overwrite a newer one.
        if (mine !== generation.current) return
        setRoutines(loadedRoutines.entries)
        setRoutineErrors(loadedRoutines.errors)
        setRuns(loadedRuns.entries)
        setLoaded(true)
      },
      (error: unknown) => {
        console.error('Could not load Today', error)
        if (mine === generation.current) setLoaded(true)
      }
    )
  }, [])

  useEffect(() => {
    // Subscribe first, so a change during the first load is not lost.
    const offRuns = window.daybreak.on('pipeline:changed', () => void reload())
    const offQueue = window.daybreak.on('runs:changed', setQueue)
    // A changed title or icon in the builder must show without waiting for a run.
    const offFiles = window.daybreak.on('builder:definitionsChanged', () => void reload())
    void reload()
    window.daybreak
      .invoke('runs:status')
      .then((status) => setQueue((current) => current ?? status))
      .catch((error: unknown) => console.error('Could not load runs', error))
    return () => {
      offRuns()
      offQueue()
      offFiles()
    }
  }, [reload])

  return { loaded, routines, routineErrors, runs, routinesByLastRun, queue, reload }
}
