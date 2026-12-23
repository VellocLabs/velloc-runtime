/**
 * `work`'s outcome, or `cut` when `signal` aborts first. No clock: the wait
 * ends on the work or on the abort. Work that is cut is left to settle on its
 * own and its late outcome is dropped.
 */
export type Waited<T> = { outcome: 'value'; value: T } | { outcome: 'failed' } | { outcome: 'cut' }

export function untilCut<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<Waited<T>> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve({ outcome: 'cut' })
      return
    }
    const cut = () => resolve({ outcome: 'cut' })
    signal?.addEventListener('abort', cut, { once: true })
    work.then(
      value => {
        signal?.removeEventListener('abort', cut)
        resolve({ outcome: 'value', value })
      },
      () => {
        signal?.removeEventListener('abort', cut)
        resolve({ outcome: 'failed' })
      },
    )
  })
}

/**
 * `untilCut` with a limit: `late` once `ms` passes with neither the work's
 * outcome nor the abort. Late work is left to settle on its own.
 */
export function untilCutOrLate<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  ms: number,
): Promise<Waited<T> | { outcome: 'late' }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ outcome: 'late' }>(resolve => {
    timer = setTimeout(() => resolve({ outcome: 'late' }), ms)
  })
  return Promise.race([untilCut(work, signal), late]).finally(() => clearTimeout(timer))
}
