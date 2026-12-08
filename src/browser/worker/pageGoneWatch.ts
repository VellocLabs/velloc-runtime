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

const owned = new WeakMap<MessagePort, Array<() => void>>()
const watched = new WeakSet<MessagePort>()

/** `release` runs if the page behind `port` goes away. */
export function ownByPage(port: MessagePort, release: () => void): void {
  const releases = owned.get(port)
  if (releases) releases.push(release)
  else owned.set(port, [release])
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
      for (const release of [disconnect, ...(owned.get(port) ?? [])]) {
        try {
          release()
        } catch (error) {
          console.warn('[page-gone] a release failed:', error)
        }
      }
      owned.delete(port)
    })
    .catch(error => console.warn('[page-gone] the lock wait failed:', error))
}
