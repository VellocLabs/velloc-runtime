/** The longest wait for a drawn frame: a page that draws none (a hidden one) still goes on. */
export const FRAME_DRAWN_CAP_MS = 600

/** What ended the wait: a drawn frame, the cap, or a page that is hidden and draws none. */
export type FrameWaitEnd = 'frame' | 'cap' | 'hidden'

/**
 * Contract: calls `done` once, after the page has drawn a frame that holds what is in the DOM
 * now (the second animation frame from this call), or after `capMs` if no frame comes. A page
 * the compositor gives few frames may not have what it just rendered on screen yet. A page that
 * is hidden when called draws no frame and its timers run late, so `done` is called in the next
 * microtask. Returns a cancel: after it, `done` is not called.
 */
export function afterFrameDrawn(
  done: (end: FrameWaitEnd) => void,
  capMs: number = FRAME_DRAWN_CAP_MS,
): () => void {
  let called = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (end: FrameWaitEnd) => {
    if (called) return
    called = true
    clearTimeout(timer)
    done(end)
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    queueMicrotask(() => finish('hidden'))
    return () => {
      called = true
    }
  }
  timer = setTimeout(() => finish('cap'), capMs)
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(() => finish('frame')))
  }
  return () => {
    called = true
    clearTimeout(timer)
  }
}
