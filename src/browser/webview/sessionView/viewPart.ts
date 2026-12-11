/**
 * Contract: a UI's own part of a session's view (F-43). A UI defines its part once, with a name,
 * a default and `load` (stored value → part value, or undefined); `useViewState` then reads and
 * writes it like `useState`, kept in the session's view across a session switch, a reopened window
 * and a restart. A value equal to the default is not stored.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { getSessionView, subscribeSessionViews, updateSessionView } from './sessionViewStore'
import { registerViewPart, type ViewPartLoad } from './viewPartRegistry'

export type ViewPart<T> = {
  readonly name: string
  readonly defaultValue: T
  readonly load: ViewPartLoad<T>
}

/** Define and register a part. Call at module level, once per name. */
export function defineViewPart<T>(part: ViewPart<T>): ViewPart<T> {
  registerViewPart(part.name, part.load)
  return part
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function loaded<T>(part: ViewPart<T>, raw: unknown): T {
  if (raw === undefined) return part.defaultValue
  try {
    return part.load(raw) ?? part.defaultValue
  } catch {
    return part.defaultValue
  }
}

/** The part's value in a session's view; the default when there is none. */
export function readViewPart<T>(part: ViewPart<T>, sessionId: string): T {
  return loaded(part, getSessionView(sessionId)?.[part.name])
}

/** Store the part's value in a session's view; the default clears it. */
export function writeViewPart<T>(part: ViewPart<T>, sessionId: string, value: T): void {
  updateSessionView(sessionId, part.name, sameJson(value, part.defaultValue) ? undefined : value)
}

/** The session whose view the parts below belong to; null before the session has an id. */
export const ViewSessionContext = createContext<string | null>(null)

type SetViewState<T> = (next: T | ((prev: T) => T)) => void

/**
 * `useState` kept in a session's view: `sessionId`, else the `ViewSessionContext` one. With no
 * session it is plain component state.
 */
export function useViewState<T>(part: ViewPart<T>, sessionId?: string | null): [T, SetViewState<T>] {
  const contextId = useContext(ViewSessionContext)
  const id = sessionId === undefined ? contextId : sessionId
  const [local, setLocal] = useState(part.defaultValue)
  const raw = useSyncExternalStore(
    subscribeSessionViews,
    () => (id ? getSessionView(id)?.[part.name] : undefined),
    () => undefined,
  )
  const value = useMemo(() => (id ? loaded(part, raw) : local), [id, part, raw, local])
  const latest = useRef(value)
  latest.current = value
  const set = useCallback<SetViewState<T>>(
    next => {
      // Against the stored value, so writes before a re-render (or another window's) are kept.
      const current = id ? readViewPart(part, id) : latest.current
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(current) : next
      latest.current = resolved
      if (id) writeViewPart(part, id, resolved)
      else setLocal(resolved)
    },
    [id, part],
  )
  return [value, set]
}
