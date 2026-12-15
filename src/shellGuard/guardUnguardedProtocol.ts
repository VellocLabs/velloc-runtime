/**
 * The calls the write guard could not hold, on the runtime protocol (F-45
 * G23): topic `shellGuard/unguarded` (`observe`), each connection seeing only
 * the sessions in its scope. No actions: dismissing the strip is the view's.
 */
import { UNGUARDED_REASON_ID, type UnguardedState } from './guardUnguarded'

export const SHELL_GUARD_UNGUARDED_TOPIC = 'shellGuard/unguarded'
export const SHELL_GUARD_UNGUARDED_EVENT = 'state'

/** The published state read defensively, or null when it is not one. */
export function readUnguardedState(value: unknown): UnguardedState | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = (value as { sessions?: unknown }).sessions
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const sessions: Record<string, string[]> = {}
  for (const [id, reasons] of Object.entries(raw)) {
    if (!Array.isArray(reasons)) continue
    sessions[id] = reasons.filter((r): r is string => typeof r === 'string' && UNGUARDED_REASON_ID.test(r))
  }
  return { sessions }
}

/** The part of the state a connection whose scope lists `scoped` may read. */
export function unguardedStateFor(state: UnguardedState, scoped: 'all' | readonly string[]): UnguardedState {
  if (scoped === 'all') return state
  return { sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => scoped.includes(id))) }
}
