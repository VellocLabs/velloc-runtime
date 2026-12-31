/**
 * Contract: keeps the model catalog of a session nobody has on screen current.
 * Each session holds a catalog of its own, and a page refreshes only those it
 * has mounted. Failures are logged: a session then keeps the catalog it has.
 */
import type { AgentWorkerInboundMessage } from './workerProtocol'

type CatalogSession = {
  readonly ports: { readonly size: number }
  readonly worker: { receiveFrame(frame: AgentWorkerInboundMessage): Promise<void> }
}

/** Has one session read the catalog again; its clients get the state that follows. */
export function refreshSessionCatalog({ worker }: Pick<CatalogSession, 'worker'>): void {
  void worker.receiveFrame({ type: 'worker.refreshModelCatalog' }).catch(error => {
    console.warn('[sessionCatalogRefresh] failed:', error instanceof Error ? error.message : error)
  })
}

/** The providers or their models changed: every session without a client reads the catalog again. */
export function refreshUnwatchedCatalogs(sessions: Iterable<CatalogSession>): void {
  for (const session of sessions) {
    if (session.ports.size === 0) refreshSessionCatalog(session)
  }
}
