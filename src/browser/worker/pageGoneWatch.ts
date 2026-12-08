/**
 * Notices a client page that went away without saying so: a destroyed or
 * crashed page runs no unload handler, and its ports report no `close` to the
 * SharedWorker. Each page holds a Web Lock for its life and names it on its
 * port; being granted that lock means the page is gone. (P-2)
 */

/** Security: the only lock names a page may ask the runtime to wait on. */
export const PAGE_ALIVE_LOCK_PREFIX = 'velloc-page-alive:'
const PAGE_ALIVE_LOCK = /^velloc-page-alive:[0-9a-f-]{36}$/

type Locks = Pick<LockManager, 'request'>

type Owned = { release: () => void; ended?: () => boolean }

const owned = new WeakMap<MessagePort, Owned[]>()
const watched = new WeakSet<MessagePort>()
const gone = new WeakSet<MessagePort>()

function runRelease(release: () => void): void {
  try {
    release()
  } catch (error) {
    console.warn('[page-gone] a release failed:', error)
  }
}

/**
 * `release` runs if the page behind `port` goes away. One that `ended` says
 * is over already is dropped at the page's next registration, so a page that
 * lives long keeps only what is still open.
 */
export function ownByPage(port: MessagePort, release: () => void, ended?: () => boolean): void {
  // The page went before this reached the worker: nothing will wait for it again.
  if (gone.has(port)) {
    runRelease(release)
    return
  }
  const live = (owned.get(port) ?? []).filter(entry => !entry.ended?.())
  live.push(ended ? { release, ended } : { release })
  owned.set(port, live)
}

/** Wait for the page behind `port`; once per port. `disconnect` drops the port itself. */
export function watchPage(
  port: MessagePort,
  lock: unknown,
  disconnect: () => void,
  locks: Locks | undefined = globalThis.navigator?.locks,
): void {
  if (!locks || typeof lock !== 'string' || !PAGE_ALIVE_LOCK.test(lock) || watched.has(port)) return
  watched.add(port)
  void locks
    .request(lock, () => {
      gone.add(port)
      for (const release of [disconnect, ...(owned.get(port) ?? []).map(entry => entry.release)]) runRelease(release)
      owned.delete(port)
    })
    .catch(error => console.warn('[page-gone] the lock wait failed:', error))
}
