/**
 * Contract: how many shared requests one person, and everyone together, may
 * start and run (F-47). `admit` resolves with a release for a request that may
 * run, waiting a short time in a bounded queue for a place, or with null when
 * there is none. Kept per person, not per connection, so a new connection
 * starts nothing afresh. `nameOf`: who somebody is by now, when two turned out
 * to be one person while their requests ran or waited.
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

export function createRequestGate(limits: RequestGateLimits, nowMs: () => number, nameOf: (identity: string) => string = identity => identity): RequestGate {
  const started = new Map<string, number[]>()
  /** Who each running request was let in for. */
  const running: string[] = []
  type Waiter = { identity: string; enter(): void }
  const queue: Waiter[] = []

  const isSame = (one: string, other: string): boolean => nameOf(one) === nameOf(other)
  const fits = (identity: string): boolean =>
    running.length < limits.total && running.filter(other => isSame(other, identity)).length < limits.perPerson

  const take = (identity: string): (() => void) => {
    running.push(identity)
    let released = false
    return () => {
      if (released) return
      released = true
      running.splice(running.indexOf(identity), 1)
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
      if (queue.filter(waiter => isSame(waiter.identity, identity)).length >= limits.waiting) return Promise.resolve(null)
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
