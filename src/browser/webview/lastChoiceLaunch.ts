/**
 * Sessions the user launched from the launcher or a project's menu, kept until
 * their first init payload is built: those start as the last session of their
 * type was set to start (F-9). An empty session a launch reuses is re-inited
 * from that choice instead.
 */
const launched = new Set<string>()
let reused: string | null = null
let reapply: ((sessionId: string) => boolean) | null = null

/** The empty session a launch was just handed in place of a new one. */
export function noteReusedSession(sessionId: string): void {
  reused = sessionId
}

/** Re-inits a reused session from the last choice; false when it has no client yet. */
export function setLastChoiceReapply(next: ((sessionId: string) => boolean) | null): void {
  reapply = next
}

export function markLastChoiceLaunch(sessionId: string): void {
  const wasReused = reused === sessionId
  reused = null
  if (wasReused && reapply?.(sessionId)) return
  launched.add(sessionId)
}

/** Whether the session was launched so; answers true once. */
export function takeLastChoiceLaunch(sessionId: string): boolean {
  return launched.delete(sessionId)
}
