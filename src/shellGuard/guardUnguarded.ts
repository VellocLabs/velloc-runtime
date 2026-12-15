/**
 * Contract: the calls the write guard could not hold (F-45 G7, G23). Pure
 * reading of the host's facts plus one realm-wide record, per session, of the
 * reasons already seen, in the order first seen. The model is told nothing
 * from here: this feeds only the warning strip above the composer.
 *   - `unguardedReason`: the reason id of a call that ran without the guard,
 *     or of a child process the guard could not follow; null otherwise.
 *   - `noteUnguardedCall`: records a session's reason once; listeners hear
 *     only of a new one.
 */
import type { BridgeShellGuardFacts } from '../browser/bridge/protocol/shellGuard'
import { createChangeListeners } from '../utils/realmHolder'

/** The reason a host gives when the first process ran guarded but a child did not (G7). */
export const CHILD_INJECT_FAILED = 'child-inject-failed'

/** Sessions kept; the oldest is dropped past this. */
export const UNGUARDED_SESSION_LIMIT = 200
/** Distinct reasons kept per session. */
export const UNGUARDED_REASON_LIMIT = 8
/** The form of a reason id that may reach the page. */
export const UNGUARDED_REASON_ID = /^[a-z0-9-]{1,40}$/

export type UnguardedState = { sessions: Record<string, string[]> }

export function unguardedReason(facts: BridgeShellGuardFacts | null): string | null {
  if (!facts) return null
  const reason = UNGUARDED_REASON_ID.test(facts.reason) ? facts.reason : ''
  if (!facts.applied) return reason || 'unknown'
  return reason === CHILD_INJECT_FAILED ? reason : null
}

const sessions = new Map<string, string[]>()
const changes = createChangeListeners('shell-guard-unguarded')

export function noteUnguardedCall(sessionId: string | undefined, facts: BridgeShellGuardFacts | null): void {
  const reason = unguardedReason(facts)
  if (!reason || !sessionId) return
  const seen = sessions.get(sessionId) ?? []
  const added = !seen.includes(reason) && seen.length < UNGUARDED_REASON_LIMIT
  // Kept in order of last activity, so the oldest dropped is the least recent.
  sessions.delete(sessionId)
  sessions.set(sessionId, added ? [...seen, reason] : seen)
  if (!added) return
  while (sessions.size > UNGUARDED_SESSION_LIMIT) {
    const oldest = sessions.keys().next().value as string
    sessions.delete(oldest)
  }
  changes.notify()
}

export function unguardedState(): UnguardedState {
  return { sessions: Object.fromEntries(Array.from(sessions, ([id, reasons]) => [id, [...reasons]])) }
}

export function onUnguardedChange(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function resetUnguardedCallsForTest(): void {
  sessions.clear()
}
