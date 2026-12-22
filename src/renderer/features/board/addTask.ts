import { useEffect } from 'react'

// The "Add task" button sits in the app's title bar, apart from the columns
// that show the new task's field, so the two meet here.
const listeners = new Set<() => void>()

/** Opens the new task field at the top of Today. */
export function requestAddTask(): void {
  for (const listener of [...listeners]) listener()
}

export function useAddTaskRequests(onRequest: () => void): void {
  useEffect(() => {
    listeners.add(onRequest)
    return () => {
      listeners.delete(onRequest)
    }
  }, [onRequest])
}
