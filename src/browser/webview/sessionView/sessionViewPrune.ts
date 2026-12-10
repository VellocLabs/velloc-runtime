/**
 * The session views' clean-up (F-43): once per page, `SESSION_VIEW_PRUNE_DELAY_MS` after start-up
 * (off the boot's path), keep the `SESSION_VIEW_MAX` most recently used views and delete the rest
 * from the cache and the runtime, with any runtime row the cache no longer holds.
 */
import { pruneSessionViews, SESSION_VIEW_MAX } from './sessionViewStore'

export const SESSION_VIEW_PRUNE_DELAY_MS = 120_000

let scheduled: ReturnType<typeof setTimeout> | null = null

/** Schedule the prune; a call while one is scheduled does nothing. Returns a cancel. */
export function scheduleSessionViewPrune(delayMs = SESSION_VIEW_PRUNE_DELAY_MS): () => void {
  if (scheduled === null) {
    scheduled = setTimeout(() => {
      pruneSessionViews(SESSION_VIEW_MAX)
    }, delayMs)
  }
  return () => {
    if (scheduled !== null) clearTimeout(scheduled)
    scheduled = null
  }
}

/** Test seam: allow a new schedule. */
export function resetSessionViewPruneForTests(): void {
  if (scheduled !== null) clearTimeout(scheduled)
  scheduled = null
}
