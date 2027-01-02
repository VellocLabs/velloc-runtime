/**
 * Which mounted threads currently cover their conversation with the loading skeleton.
 *
 * Contract: a thread registers once per mount, reports its own state after each commit and
 * releases on unmount. One session can be mounted by more than one thread at a time, so the
 * state of a session is that of all its live reporters: `undefined` with none that reported
 * (a reader can tell "not mounted yet" from "conversation shown"), `true` while any of them
 * shows the skeleton. A state, not an event: a reader that starts late still sees it.
 */
const reportsBySession = new Map<string, Map<symbol, boolean>>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

export type LoadingSkeletonReporter = {
  report(shown: boolean): void
  release(): void
}

export function registerLoadingSkeleton(sessionId: string): LoadingSkeletonReporter {
  const token = Symbol(sessionId)
  return {
    report(shown) {
      let reports = reportsBySession.get(sessionId)
      if (!reports) {
        reports = new Map()
        reportsBySession.set(sessionId, reports)
      }
      if (reports.get(token) === shown) return
      reports.set(token, shown)
      notify()
    },
    release() {
      const reports = reportsBySession.get(sessionId)
      if (!reports?.delete(token)) return
      if (reports.size === 0) reportsBySession.delete(sessionId)
      notify()
    },
  }
}

export function loadingSkeletonState(sessionId: string): boolean | undefined {
  const reports = reportsBySession.get(sessionId)
  if (!reports || reports.size === 0) return undefined
  for (const shown of reports.values()) {
    if (shown) return true
  }
  return false
}

export function subscribeLoadingSkeleton(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Whether a session's client is attached to its runtime: idle (`ready`) or with a turn in
 * flight (`submitting`). A page that opens on a running session never sees `ready` until the
 * turn ends, and is as usable as an idle one.
 */
export function sessionIsAttached(status: string): boolean {
  return status === 'ready' || status === 'submitting'
}

/** Whether a session has opened: attached, or in error over a snapshot of an opening or open runtime. */
export function sessionHasOpened(session: {
  status: string
  snapshot: { initialized?: boolean; uiReady?: boolean } | null
}): boolean {
  return (
    sessionIsAttached(session.status) ||
    (session.status === 'error' &&
      (session.snapshot?.initialized === true || session.snapshot?.uiReady === true))
  )
}

/**
 * Whether the shown session's conversation is on screen in place of its loading skeleton:
 * the session has opened with a non-empty snapshot and its threads report no skeleton.
 */
export function conversationReplacedSkeleton(
  session: { status: string; snapshot: { messageCount: number; initialized?: boolean; uiReady?: boolean } | null },
  skeletonShown: boolean | undefined,
): boolean {
  return (
    sessionHasOpened(session) &&
    session.snapshot != null &&
    session.snapshot.messageCount > 0 &&
    skeletonShown === false
  )
}
