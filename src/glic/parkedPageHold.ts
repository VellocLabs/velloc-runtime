/**
 * Keeps a closed window's page from being destroyed while it holds work that
 * exists nowhere else. The desktop shell keeps a parked page that runs a
 * dedicated worker (P-2), so one is run exactly while the page is hidden and
 * something holds it.
 */

type HoldDocument = Pick<Document, 'visibilityState' | 'addEventListener'>

export type ParkedPageHoldDeps = {
  doc: () => HoldDocument | undefined
  spawn: () => { terminate(): void }
}

/** A hold registry; the returned function takes one hold and returns its release. */
export function createParkedPageHold(deps: ParkedPageHoldDeps): () => () => void {
  let holds = 0
  let worker: { terminate(): void } | null = null
  let listening = false

  const sync = (): void => {
    const wanted = holds > 0 && deps.doc()?.visibilityState === 'hidden'
    if (wanted && !worker) {
      try {
        worker = deps.spawn()
      } catch (error) {
        console.warn('[parked-page] could not hold the page:', error)
      }
    } else if (!wanted && worker) {
      worker.terminate()
      worker = null
    }
  }

  return () => {
    if (!listening) {
      deps.doc()?.addEventListener('visibilitychange', sync)
      listening = true
    }
    holds += 1
    sync()
    let released = false
    return () => {
      if (released) return
      released = true
      holds -= 1
      sync()
    }
  }
}

/** Hold this page until the returned release is called; release is idempotent. */
export const holdParkedPage = createParkedPageHold({
  doc: () => (typeof document === 'undefined' ? undefined : document),
  spawn: () =>
    new Worker(new URL('./parkedPageHold.worker.ts', import.meta.url), {
      type: 'module',
      name: 'nexus-parked-page-hold',
    }),
})
