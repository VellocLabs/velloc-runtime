/**
 * Changes of where a session starts that are still being applied (F-9). The
 * composer shows a change at once; a message waits for it, so the session has
 * the folders the person saw when they sent it.
 */
const pending = new Map<string, Promise<void>>()

/** Holds the session's messages until `change` and those noted before it settle; `change` must not reject. */
export function notePlaceChange(sessionId: string, change: Promise<void>): void {
  const held = Promise.all([pending.get(sessionId), change]).then(() => {
    if (pending.get(sessionId) === held) pending.delete(sessionId)
  })
  pending.set(sessionId, held)
}

/** Resolves once no change is being applied to the session, also one made while waiting; null when there is none. */
export function placeSettled(sessionId: string): Promise<void> | null {
  const change = pending.get(sessionId)
  return change ? change.then(() => placeSettled(sessionId) ?? undefined) : null
}
