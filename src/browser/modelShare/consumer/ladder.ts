/**
 * Contract: how long to wait before a connection is tried again (F-47): `soon`
 * after a good one was lost, and longer with each step while none lasts.
 */
export type LadderSteps = { soon: number; steps: readonly number[] }

export type Ladder = {
  /** A try came to nothing; answers the wait before the next. */
  failed(): number
  /** One that lasted `stoodMs` was lost. */
  lost(stoodMs: number): number
  reset(): void
}

/** One that lasted `steadyMs` begins anew; after one of at least `briefMs` the wait is never longer than the first step. */
export function createLadder({ soon, steps }: LadderSteps, steadyMs: number, briefMs = steadyMs): Ladder {
  /** 0: `soon` comes next. */
  let level = 0
  const next = (): number => {
    const wait = level === 0 ? soon : steps[Math.min(level, steps.length) - 1]!
    level += 1
    return wait
  }
  return {
    failed() {
      level = Math.max(level, 1)
      return next()
    },
    lost(stoodMs) {
      if (stoodMs >= steadyMs) level = 0
      else if (stoodMs >= briefMs) level = Math.min(level, 1)
      return next()
    },
    reset: () => void (level = 0),
  }
}
