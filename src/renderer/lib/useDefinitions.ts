import { useCallback, useEffect, useState } from 'react'
import type { BuilderDefinitions } from '@shared/builder'
import { errorMessage } from './errors'

export interface Definitions {
  definitions?: BuilderDefinitions
  error?: string
  /** Reads them again now, e.g. right after I discarded changes. */
  reload(): Promise<void>
}

/**
 * The routines and sources, read again whenever main says a file under
 * `sources/` or `routines/` changed, so every screen shows what is on disk.
 */
export function useDefinitions(): Definitions {
  const [definitions, setDefinitions] = useState<BuilderDefinitions>()
  const [error, setError] = useState<string>()

  const reload = useCallback(
    (): Promise<void> =>
      window.daybreak.invoke('builder:definitions').then(
        (loaded) => {
          setDefinitions(loaded)
          setError(undefined)
        },
        (e: unknown) => setError(errorMessage(e))
      ),
    []
  )

  useEffect(() => {
    const off = window.daybreak.on('builder:definitionsChanged', () => void reload())
    void reload()
    return off
  }, [reload])

  return { definitions, error, reload }
}
