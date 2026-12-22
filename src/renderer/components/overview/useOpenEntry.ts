import { useCallback, useEffect, useRef, useState } from 'react'

export interface OpenEntry {
  /** The entry whose detail view shows; unset: the grid. */
  openId?: string
  open: (id: string) => void
  close: () => void
  /** Pass to the entry's card, so Back can give it the focus again. */
  cardRef: (id: string) => (element: HTMLButtonElement | null) => void
}

/** Which entry is open, and the focus back on its card after Back. */
export function useOpenEntry(): OpenEntry {
  const [openId, setOpenId] = useState<string>()
  const cards = useRef(new Map<string, HTMLButtonElement>())
  const returnTo = useRef<string>(undefined)

  useEffect(() => {
    if (openId !== undefined || returnTo.current === undefined) return
    cards.current.get(returnTo.current)?.focus()
    returnTo.current = undefined
  }, [openId])

  const close = useCallback(() => {
    returnTo.current = openId
    setOpenId(undefined)
  }, [openId])

  const cardRef = useCallback(
    (id: string) =>
      (element: HTMLButtonElement | null): void => {
        if (element) cards.current.set(id, element)
        else cards.current.delete(id)
      },
    []
  )

  return { openId, open: setOpenId, close, cardRef }
}
