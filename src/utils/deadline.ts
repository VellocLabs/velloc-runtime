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
