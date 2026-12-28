/**
 * Contract: how fast one person may send or receive (F-47). `spend` counts
 * bytes and may go over what is left, so that one large message passes; `wait`
 * is what the next one pays for it. It resolves with 0 once the person is
 * within the rate again. When that takes longer than `maxWaitMs`, or `signal`
 * aborts, it resolves with the milliseconds still missing. Kept per person, so
 * more conversations or a new connection gain nothing. Without a rate nothing
 * waits.
 */
export type Rate = {
  bytesPerSecond: number
  /** May go at once after a quiet time. */
  burstBytes: number
}

export type Pace = {
  spend(person: string, bytes: number): void
  wait(person: string, signal: AbortSignal): Promise<number>
  /** Milliseconds until the person is within the rate again. */
  owedMs(person: string): number
}

export function createPace(rate: Rate | undefined, maxWaitMs: number, nowMs: () => number): Pace {
  /** What is left to spend at a time; below zero it has to be waited for. */
  const accounts = new Map<string, { left: number; at: number }>()

  const account = (person: string, { bytesPerSecond, burstBytes }: Rate): { left: number; at: number } => {
    const known = accounts.get(person)
    const at = nowMs()
    const left = known ? Math.min(burstBytes, known.left + (Math.max(0, at - known.at) / 1000) * bytesPerSecond) : burstBytes
    const now = { left, at }
    accounts.set(person, now)
    return now
  }

  const owedMs = (person: string): number =>
    rate ? Math.max(0, (-account(person, rate).left / rate.bytesPerSecond) * 1000) : 0

  return {
    owedMs,
    spend(person, bytes) {
      if (rate) account(person, rate).left -= bytes
    },
    async wait(person, signal) {
      const needed = owedMs(person)
      if (needed === 0) return 0
      if (signal.aborted) return needed
      await new Promise<void>(resolve => {
        const done = (): void => {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, Math.min(needed, maxWaitMs))
        signal.addEventListener('abort', done)
      })
      return signal.aborted ? needed : Math.max(0, needed - maxWaitMs)
    },
  }
}
