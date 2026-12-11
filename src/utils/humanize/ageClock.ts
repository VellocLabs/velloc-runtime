/** How often age labels are read again. */
export const AGE_TICK_MS = 15_000

const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined
let tickAt = Date.now()

/**
 * The time age labels are measured against. It moves only on a tick, so two
 * reads in one render agree; with no subscriber it catches up once it is a
 * tick or more off.
 */
export function ageClockNow(): Date {
  if (timer === undefined && Math.abs(Date.now() - tickAt) >= AGE_TICK_MS) tickAt = Date.now()
  return new Date(tickAt)
}

/**
 * Calls `onTick` every `AGE_TICK_MS` until the returned function is called.
 * All subscribers share one timer, which stops with the last of them.
 */
export function subscribeAgeClock(onTick: () => void): () => void {
  listeners.add(onTick)
  timer ??= setInterval(() => {
    tickAt = Date.now()
    listeners.forEach((listener) => listener())
  }, AGE_TICK_MS)
  return () => {
    listeners.delete(onTick)
    if (listeners.size > 0) return
    clearInterval(timer)
    timer = undefined
  }
}
