/**
 * Contract: how many shared requests one person, and everyone together, may
 * start and run (F-47). `admit` resolves with a release for a request that may
 * run, waiting a short time in a bounded queue for a place, or with null when
 * there is none. Kept per person, not per connection, so a new connection
 * starts nothing afresh.
 */
export type RequestGateLimits = {
  perMinute: number
  perPerson: number
  total: number
  /** Requests of one person that may wait. */
  waiting: number
  waitMs: number
}

export type RequestGate = {
  /** Counts one more request; false when the last minute already holds the limit. */
  countRequest(identity: string): boolean
  admit(identity: string, signal: AbortSignal): Promise<(() => void) | null>
}

export function createRequestGate(limits: RequestGateLimits, nowMs: () => number): RequestGate {
  const started = new Map<string, number[]>()
  const running = new Map<string, number>()
  let total = 0
  type Waiter = { identity: string; enter(): void }
  const queue: Waiter[] = []

  const fits = (identity: string): boolean => total < limits.total && (running.get(identity) ?? 0) < limits.perPerson

  const take = (identity: string): (() => void) => {
    total += 1
    running.set(identity, (running.get(identity) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      total -= 1
      const left = running.get(identity)! - 1
      if (left > 0) running.set(identity, left)
      else running.delete(identity)
      // Someone at their own limit does not hold up those behind them.
      for (const waiter of Array.from(queue)) if (fits(waiter.identity)) waiter.enter()
    }
  }

  return {
    countRequest(identity) {
      const since = nowMs() - 60_000
      const recent = (started.get(identity) ?? []).filter(at => at > since)
      const free = recent.length < limits.perMinute
      if (free) recent.push(nowMs())
      started.set(identity, recent)
      return free
    },
    admit(identity, signal) {
      if (signal.aborted) return Promise.resolve(null)
      if (fits(identity)) return Promise.resolve(take(identity))
      if (queue.filter(waiter => waiter.identity === identity).length >= limits.waiting) return Promise.resolve(null)
      return new Promise(resolve => {
        const leave = (release: (() => void) | null): void => {
          clearTimeout(timer)
          signal.removeEventListener('abort', giveUp)
          queue.splice(queue.indexOf(waiter), 1)
          resolve(release)
        }
        const giveUp = (): void => leave(null)
        const waiter: Waiter = { identity, enter: () => leave(take(identity)) }
        const timer = setTimeout(giveUp, limits.waitMs)
        signal.addEventListener('abort', giveUp)
        queue.push(waiter)
      })
    },
  }
}
