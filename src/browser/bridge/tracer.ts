/**
 * Opt-in bridge tracer for end-to-end tests: appends every request and response
 * to `globalThis.__NEXUS_BRIDGE_TRACE__`. Strictly an observer; installed only
 * under `?e2eTrace=1` (or `globalThis.__NEXUS_E2E_TRACE__ === true`) when
 * `areE2eTestSurfacesEnabled()` also holds.
 */

import type {BrowserBridgeTransport} from './browserBridgeProtocol'
import {areE2eTestSurfacesEnabled, isE2eTraceSwitchOn} from './e2eTestSurfaces'

// Which path a guest → host request took. `direct` is the page's own C++
// port (boot catalog calls, the binary-registry publish); `runtime` is
// the page's host transport over the runtime connection, which reaches C++
// through the SharedWorker's host-proxy table.
// A request is recorded on exactly one of the two.
export type BridgeTransportLabel = 'direct' | 'runtime'

export interface BridgeTraceEvent {
  dir: 'request' | 'response'
  transport: BridgeTransportLabel
  id: string
  namespace: string
  capability: string
  action: string
  /** Only on 'response'. */
  ok?: boolean
  /** Only on 'response' — ms since the matching 'request'. */
  ms?: number
  /** High-resolution timestamp in ms (performance.now). */
  at: number
}

declare global {
  // eslint-disable-next-line no-var
  var __NEXUS_BRIDGE_TRACE__: BridgeTraceEvent[] | undefined
}

/** The e2e trace switch alone; test surfaces also need `areE2eTestSurfacesEnabled()`. */
export function isBridgeTraceEnabled(): boolean {
  return isE2eTraceSwitchOn()
}

/** Whether the tracer installs: the trace switch and the host's test surfaces. */
export function isBridgeTracerActive(): boolean {
  return isE2eTraceSwitchOn() && areE2eTestSurfacesEnabled()
}

function buffer(): BridgeTraceEvent[] {
  if (!globalThis.__NEXUS_BRIDGE_TRACE__) {
    globalThis.__NEXUS_BRIDGE_TRACE__ = []
  }
  return globalThis.__NEXUS_BRIDGE_TRACE__
}

/**
 * Wraps a transport's `request()` so every call is recorded before it leaves
 * and again when the response resolves. Returns the same transport reference
 * (mutated in-place) for call-site brevity.
 */
export function traceTransport<T extends BrowserBridgeTransport>(
  transport: T,
  label: BridgeTransportLabel,
): T {
  const original = transport.request.bind(transport)
  ;(transport as BrowserBridgeTransport).request = (async (request: any) => {
    const route = request.route ?? {}
    const at = performance.now()
    const evt: BridgeTraceEvent = {
      dir: 'request',
      transport: label,
      id: String(request.id ?? ''),
      namespace: String(route.namespace ?? ''),
      capability: String(route.capability ?? ''),
      action: String(route.action ?? ''),
      at,
    }
    buffer().push(evt)

    const response = await original(request)
    buffer().push({
      dir: 'response',
      transport: label,
      id: evt.id,
      namespace: evt.namespace,
      capability: evt.capability,
      action: evt.action,
      ok: Boolean(response?.ok),
      ms: performance.now() - at,
      at: performance.now(),
    })
    return response
  }) as typeof transport.request
  return transport
}

/**
 * Install tracing on the page's host transport over the runtime connection,
 * if enabled. Every page host request rides it (phase 4), so each is
 * recorded once, labelled `runtime`; the direct label is left to the page's
 * boot-time calls on its raw port.
 */
export function installRuntimeHostTracerIfEnabled(transport: BrowserBridgeTransport): void {
  if (!isBridgeTracerActive()) return
  buffer()
  traceTransport(transport, 'runtime')
}

/**
 * Install tracing on the direct transport if enabled. Idempotent.
 */
export function installBridgeTracerIfEnabled(transports: {
  direct: BrowserBridgeTransport
}): void {
  if (!isBridgeTracerActive()) return
  // Mark the buffer exists so readers can distinguish "tracer off" from
  // "tracer on but no traffic yet".
  buffer()
  traceTransport(transports.direct, 'direct')
  // eslint-disable-next-line no-console
  console.info('[NexusTrace][BridgeTracer] installed')
}
