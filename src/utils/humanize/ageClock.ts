/** How often age labels are read again. */
export const AGE_TICK_MS = 15_000

const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

/**
 * Calls `onTick` every `AGE_TICK_MS` until the returned function is called.
 * All subscribers share one timer, which stops with the last of them.
 */
export function subscribeAgeClock(onTick: () => void): () => void {
  listeners.add(onTick)
  timer ??= setInterval(() => listeners.forEach((listener) => listener()), AGE_TICK_MS)
  return () => {
    listeners.delete(onTick)
    if (listeners.size > 0) return
    clearInterval(timer)
    timer = undefined
  }
}
