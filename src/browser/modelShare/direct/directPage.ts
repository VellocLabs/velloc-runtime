/**
 * Contract: the runtime's way to the page that can hold direct connections
 * (F-47). There is none without a runtime host page, and then everything goes
 * through the relay. Part of the runtime's start: it loads nothing.
 */
import type { PeerRequest } from './peerWire'

let page: MessagePort | null = null
const losses = new Set<() => void>()
const arrivals = new Set<() => void>()

/** The ports of a page that crashed report nothing, so what it held is told here. */
function lose(): void {
  for (const lost of Array.from(losses)) lost()
}

/** `lost` runs when the page that holds what was opened is gone; returns how to stop that. */
export function onPageLost(lost: () => void): () => void {
  losses.add(lost)
  return () => losses.delete(lost)
}

/** `there` runs when a page is there that was not before; returns how to stop that. */
export function onPageThere(there: () => void): () => void {
  arrivals.add(there)
  return () => arrivals.delete(there)
}

/** A page that loaded again replaces the one before it. */
export function setDirectPage(port: MessagePort): void {
  page?.close()
  lose()
  page = port
  port.start()
  for (const there of Array.from(arrivals)) there()
}

export function dropDirectPage(port: MessagePort): void {
  port.close()
  if (page !== port) return
  page = null
  lose()
}

export const hasDirectPage = (): boolean => page !== null

/** Asks the page for a connection; the answer's port speaks `ToPeerPage` and `FromPeerPage`. Null when there is no page. */
export function openPeerPort(request: PeerRequest): MessagePort | null {
  if (!page) return null
  const { port1, port2 } = new MessageChannel()
  page.postMessage(request, [port2])
  return port1
}

/** The page's end: hands each connection asked for to code loaded only then. */
export function serveDirectPage(port: MessagePort): void {
  port.addEventListener('message', (event: MessageEvent<PeerRequest>) => {
    const own = event.ports[0]
    if (!own || event.data?.type !== 'peer.open') return
    // The port is not started yet, so what is sent meanwhile waits in it.
    import('./peerPage').then(({ servePeer }) => servePeer(own, event.data), () => own.close())
  })
  port.start()
}
