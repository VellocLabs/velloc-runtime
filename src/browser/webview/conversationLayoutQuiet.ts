import { useEffect, useState } from 'react'

/** How long the shown conversation's height and scroll must hold still to count as laid out. */
export const LAYOUT_QUIET_MS = 150
const SAMPLE_MS = 50

/** The shown session's conversation viewport, or null when it has none (yet). */
function viewportOf(sessionId: string): HTMLElement | null {
  const section = document.querySelector(`[data-session-section="${CSS.escape(sessionId)}"]`)
  return section?.querySelector<HTMLElement>('.aui-thread-viewport') ?? null
}

function layoutKey(sessionId: string): string {
  const viewport = viewportOf(sessionId)
  if (!viewport) return 'none'
  return `${viewport.scrollHeight}:${Math.round(viewport.scrollTop)}:${viewport.clientHeight}`
}

/**
 * Contract: false while not `watching`; while it watches, true once the shown session's
 * conversation has kept its height and scroll position for `LAYOUT_QUIET_MS`, and stays true
 * until it stops watching. A hidden page paints nothing, so it counts as quiet at once. Callers
 * cap the wait themselves.
 */
export function useConversationLayoutQuiet(watching: boolean, sessionId: string): boolean {
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    if (!watching) {
      setQuiet(false)
      return
    }
    if (quiet) return
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
      setQuiet(true)
      return
    }
    let key = layoutKey(sessionId)
    let stillSince = Date.now()
    const timer = setInterval(() => {
      const next = layoutKey(sessionId)
      const now = Date.now()
      if (next !== key) {
        key = next
        stillSince = now
      } else if (now - stillSince >= LAYOUT_QUIET_MS) {
        setQuiet(true)
      }
    }, SAMPLE_MS)
    return () => clearInterval(timer)
  }, [watching, quiet, sessionId])
  return quiet
}
