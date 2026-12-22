import { useEffect, useRef, useState } from 'react'
import type { BuilderWriteDraftResult } from '@shared/builder'

export interface FileForm<F> {
  form: F
  setForm(form: F): void
  /** The file changed on disk while the form had edits of mine. */
  stale: boolean
  /** Puts the file's values in the form. My edits are lost. */
  loadFile(): void
  /** Keeps my edits. They are written over the file's change. */
  keepEdits(): void
  /** After a submit: the form shows what main wrote to the file. */
  markSaved(form: F): void
  /** Writes my edits now, e.g. before the chat shows. */
  flush(): void
}

export interface FileFormOptions<F, E extends { hash: string }> {
  /** The form's file as main read it; unset while it has none. */
  file: E | undefined
  initial: () => F
  fromFile: (entry: E) => F
  toDefinition: (form: F) => unknown
  /** Writes the form to its file if it still has `expectedHash`. */
  write: (form: F, expectedHash: string) => Promise<BuilderWriteDraftResult>
  /** False while the form is new or has problems: such a form is not written. */
  canWrite: (form: F) => boolean
  /** The chat is answering and can write the same file. */
  paused: boolean
  delayMs: number
  onError: (message: string) => void
}

interface State<F, E> {
  form: F
  /** The form as it was when it last matched the file. */
  base: F
  /** The hash of the file that `base` matches. Unset: not known yet, so nothing is written. */
  hash: string | undefined
  /** The last file hash this form looked at. */
  seen: string | undefined
  stale: boolean
  pending: E | undefined
}

/**
 * A form that follows its file, and writes my edits to it after a short
 * pause. The chat's Save commits what is on disk, so the edits must be
 * there. The builder chat (or I, in another app) can change the file while
 * the form is open: with no edits of mine the form takes the new values,
 * with edits it asks. A write sends the hash of the file the form last saw,
 * so it never writes over a change it did not see.
 */
export function useFileForm<F, E extends { hash: string }>(
  options: FileFormOptions<F, E>
): FileForm<F> {
  const { file, fromFile, toDefinition } = options
  const [state, setState] = useState<State<F, E>>(() => {
    const form = options.initial()
    return {
      form,
      base: form,
      hash: file?.hash,
      seen: file?.hash,
      stale: false,
      pending: undefined
    }
  })
  const same = (a: F, b: F): boolean =>
    JSON.stringify(toDefinition(a)) === JSON.stringify(toDefinition(b))

  // Set during render, not in an effect, so the old values never show for a frame.
  if (file !== undefined && state.seen !== file.hash) {
    if (same(fromFile(file), state.base)) {
      // My own write, or a change that gives the same values.
      setState({ ...state, seen: file.hash, hash: file.hash })
    } else if (same(state.form, state.base)) {
      const form = fromFile(file)
      setState({
        form,
        base: form,
        hash: file.hash,
        seen: file.hash,
        stale: false,
        pending: undefined
      })
    } else {
      setState({ ...state, seen: file.hash, stale: true, pending: file })
    }
  }

  const dirty =
    options.canWrite(state.form) &&
    !options.paused &&
    !state.stale &&
    state.hash !== undefined &&
    !same(state.form, state.base)

  // The latest values, for a write that a timer or `flush` starts.
  const latest = useRef({ state, dirty, options })
  useEffect(() => {
    latest.current = { state, dirty, options }
  })
  const writing = useRef(false)

  const writeNow = (): void => {
    const { state: current, dirty: needed, options: opts } = latest.current
    if (!needed || writing.current || current.hash === undefined) return
    writing.current = true
    const sent = current.form
    opts
      .write(sent, current.hash)
      .then((result) => {
        // `seen` stays: until main reads the file again, `file` is still the old one,
        // and it must not look like a new change.
        if (result.outcome === 'written') {
          setState((now) => ({ ...now, base: sent, hash: result.hash }))
        }
        // `conflict`: the file's own reload shows the change. `busy`: written after the turn.
        // `problems`: the form shows the same problems itself.
      })
      .catch((error: unknown) =>
        opts.onError(
          `Could not write the form: ${error instanceof Error ? error.message : String(error)}`
        )
      )
      .finally(() => {
        writing.current = false
      })
  }

  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(writeNow, options.delayMs)
    return () => clearTimeout(timer)
    // writeNow reads `latest`, so the timer only restarts when the form changes.
  }, [dirty, state.form, state.base, options.delayMs])

  // Closing the builder must not lose edits made just before.

  useEffect(() => () => writeNow(), [])

  return {
    form: state.form,
    stale: state.stale,
    setForm: (form) => setState((current) => ({ ...current, form })),
    loadFile: () =>
      setState((current) => {
        if (current.pending === undefined) return { ...current, stale: false }
        const form = fromFile(current.pending)
        const hash = current.pending.hash
        return { ...current, form, base: form, hash, stale: false, pending: undefined }
      }),
    keepEdits: () =>
      setState((current) => ({
        ...current,
        hash: current.pending?.hash ?? current.hash,
        stale: false,
        pending: undefined
      })),
    markSaved: (form) =>
      // The submit wrote the file, so its hash is known only on the next reload.
      setState((current) => ({
        ...current,
        form,
        base: form,
        hash: undefined,
        seen: undefined,
        stale: false,
        pending: undefined
      })),
    flush: writeNow
  }
}
