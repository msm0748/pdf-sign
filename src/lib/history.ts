import { useCallback, useState } from 'react'
import type { Obj } from '../types'

interface State {
  past: Obj[][]
  present: Obj[]
  future: Obj[][]
  /** Where an in-progress preview started; becomes the undo point when it ends. */
  base: Obj[] | null
}

const LIMIT = 100

function push(s: State, undoPoint: Obj[], present: Obj[]): State {
  if (undoPoint === present) return { ...s, present, base: null }
  return { past: [...s.past, undoPoint].slice(-LIMIT), present, future: [], base: null }
}

/**
 * Object list with undo/redo.
 * - `commit(next)` records one history step.
 * - `preview(next)` changes the list without a step (used while dragging or typing).
 *   `endPreview` then records the whole preview as one step, and `cancelPreview`
 *   throws it away. A `commit` during a preview includes the preview in its step.
 * All updaters are pure, so they are safe under StrictMode double-invocation.
 */
export function useObjectHistory() {
  const [state, setState] = useState<State>({ past: [], present: [], future: [], base: null })

  const commit = useCallback((next: Obj[] | ((cur: Obj[]) => Obj[])) => {
    setState((s) => push(s, s.base ?? s.present, typeof next === 'function' ? next(s.present) : next))
  }, [])

  const preview = useCallback((next: (cur: Obj[]) => Obj[]) => {
    setState((s) => ({ ...s, base: s.base ?? s.present, present: next(s.present) }))
  }, [])

  const endPreview = useCallback(() => {
    setState((s) => (s.base ? push(s, s.base, s.present) : s))
  }, [])

  const cancelPreview = useCallback(() => {
    setState((s) => (s.base ? { ...s, present: s.base, base: null } : s))
  }, [])

  const undo = useCallback(() => {
    setState((s) => {
      if (s.base || !s.past.length) return s
      return {
        past: s.past.slice(0, -1),
        present: s.past[s.past.length - 1],
        future: [s.present, ...s.future],
        base: null,
      }
    })
  }, [])

  const redo = useCallback(() => {
    setState((s) => {
      if (s.base || !s.future.length) return s
      return { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1), base: null }
    })
  }, [])

  /** Starts a fresh history whose first state is `initial` (cannot be undone past it). */
  const reset = useCallback((initial: Obj[] = []) => {
    setState({ past: [], present: initial, future: [], base: null })
  }, [])

  return {
    objects: state.present,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    commit,
    preview,
    endPreview,
    cancelPreview,
    undo,
    redo,
    reset,
  }
}

export type ObjectHistory = ReturnType<typeof useObjectHistory>
