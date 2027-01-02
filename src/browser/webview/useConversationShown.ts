import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  conversationReplacedSkeleton,
  loadingSkeletonState,
  subscribeLoadingSkeleton,
} from './loadingSkeletonPresence'

/**
 * Whether the shown session's conversation has been on screen in place of its loading
 * skeleton. Latches: once true it stays true for the life of the caller, whatever session
 * is shown later. Reads the skeleton as a state, so the answer does not depend on whether
 * the snapshot or the transcript reached the page first.
 */
export function useConversationShown(
  session: { status: string; snapshot: { messageCount: number; initialized?: boolean; uiReady?: boolean } | null },
  sessionId: string,
): boolean {
  const skeletonShown = useSyncExternalStore(subscribeLoadingSkeleton, () =>
    loadingSkeletonState(sessionId),
  )
  const shownNow = conversationReplacedSkeleton(session, skeletonShown)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!shownNow || shown) return
    setShown(true)
    const marks = (globalThis as { __nexusBootMarks?: Record<string, number> })
      .__nexusBootMarks ?? {}
    if (marks.threadWelcomeRealUnmountedMs == null) {
      marks.threadWelcomeRealUnmountedMs = Date.now()
      ;(globalThis as { __nexusBootMarks?: Record<string, number> }).__nexusBootMarks = marks
    }
  }, [shownNow, shown])
  return shown
}
