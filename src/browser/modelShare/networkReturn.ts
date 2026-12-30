/**
 * Contract: tells when a connection that could not be made may be possible
 * again (F-47): the network is back, or the computer woke. A computer that is
 * on no network dials nothing by itself.
 */

const LOOK_MS = 30_000
/** A look this much later than it was due: the computer slept meanwhile. */
const LATE_MS = 30_000

export const isOffline = (): boolean => globalThis.navigator?.onLine === false

/** `back` runs each time; returns how to stop that. */
export function onReturn(back: () => void): () => void {
  let seen = Date.now()
  const timer = setInterval(() => {
    const late = Date.now() - seen - LOOK_MS
    seen = Date.now()
    if (late >= LATE_MS) back()
  }, LOOK_MS)
  globalThis.addEventListener?.('online', back)
  return () => {
    clearInterval(timer)
    globalThis.removeEventListener?.('online', back)
  }
}
