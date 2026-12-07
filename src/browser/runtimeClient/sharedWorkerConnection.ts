/**
 * Connecting the guest page to its SharedWorker's `RuntimeHub`.
 *
 * `bridge.attachRuntimePort` is the one message outside the protocol on this
 * path: it transfers one end of a `MessageChannel` to the
 * SharedWorker, which hands it to the hub as a `ClientConnection`. Everything
 * after that is frames on the transferred port.
 */
import { PAGE_ALIVE_LOCK_PREFIX } from '../worker/pageGoneWatch'
import type { ClientDescriptor, ClientKind, ScopeMode } from '../runtimeProtocol'
import {
  MESSAGE_PORT_TRANSPORT_LIMITS,
  createMessagePortTransport,
  type WorkerErrorSource,
} from '../runtimeTransport'
import { connectRuntime, type RuntimeConnection } from './RuntimeConnection'
import { randomUuid } from '../../utils/randomUuid'
import type { PortDelegation } from '../runtimeHub/portDelegation'

export type SharedWorkerConnectOptions = {
  /** Same hint the legacy WebUI attach carries; often empty in production. */
  homeDir: string
  panelId?: string
  kind?: ClientKind
  displayName?: string
  /** Bundle build stamp, diagnostics only. */
  build?: string
  /** Stable install id; defaults to one kept in `localStorage`, or a fresh uuid when storage is unavailable. */
  clientId?: string
  /** `hello.scopeCeiling` — connect with less than `local` grants (the `?rtScope=` dev / e2e knob). */
  scopeCeiling?: ScopeMode
  /**
   * Default `0`: a request to this page's own SharedWorker, and a blob read
   * from it, ends on its answer or when the connection closes. One still
   * waiting after `SLOW_LOCAL_REQUEST_NOTICE_MS` is reported once and goes on
   * waiting.
   */
  requestTimeoutMs?: number
  /** Where a slow request is reported. Default: a console warning. */
  onSlowRequest?: (route: string, afterMs: number) => void
  /**
   * Forwarded to `connectRuntime`; `0` waits for `welcome` indefinitely —
   * which is only safe with `worker` set, since a SharedWorker whose script
   * never loads answers nothing on any port.
   */
  handshakeTimeoutMs?: number
  /**
   * The `SharedWorker` object `sharedWorkerPort` belongs to. Its `error`
   * event (script failed to fetch or parse) is the one signal a dead worker
   * gives, and it is fired at this object, never on a port: wired, it fails
   * the connection (`RuntimeConnectionClosedError` `transport` /
   * `worker-error`) instead of leaving it connecting for good.
   */
  worker?: WorkerErrorSource
}

/** How long a local request waits before it is reported as slow. It decides nothing. */
export const SLOW_LOCAL_REQUEST_NOTICE_MS = 10_000

const CLIENT_ID_STORAGE_KEY = 'nexus.runtimeClientId'

/** A per-install client id: stable across reloads where storage exists, fresh otherwise. */
export function resolveRuntimeClientId(): string {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage
    const existing = storage?.getItem(CLIENT_ID_STORAGE_KEY)
    if (existing) return existing
    const fresh = randomUuid()
    storage?.setItem(CLIENT_ID_STORAGE_KEY, fresh)
    return fresh
  } catch {
    return randomUuid()
  }
}

/**
 * Transfer a fresh port to the SharedWorker and return the page's end. Split
 * from `connectRuntimeOverSharedWorker` so a test can drive the port directly.
 */
export function attachRuntimePort(
  sharedWorkerPort: MessagePort,
  options: { homeDir: string; panelId?: string; delegate?: PortDelegation },
): MessagePort {
  const channel = new MessageChannel()
  sharedWorkerPort.postMessage(
    {
      type: 'bridge.attachRuntimePort',
      homeDir: options.homeDir,
      ...(options.panelId !== undefined ? { panelId: options.panelId } : {}),
      ...(options.delegate !== undefined ? { delegate: options.delegate } : {}),
    },
    [channel.port2],
  )
  return channel.port1
}

/** SharedWorker ports whose page-unload release is already wired. */
const disconnectWired = new WeakSet<MessagePort>()

/**
 * Tell the SharedWorker this page's port is going away; it gets no unload event,
 * so the port would otherwise stay in the hub, every `session.ports` set and the
 * diagnostics subscribers. Fires on `pagehide`, `beforeunload` as fallback; once
 * per port, idempotent, a no-op in a realm without page events.
 */
export function installPortDisconnectOnUnload(sharedWorkerPort: MessagePort): void {
  if (disconnectWired.has(sharedWorkerPort)) return
  const target = globalThis as {
    addEventListener?: (type: string, listener: () => void) => void
  }
  if (typeof target.addEventListener !== 'function') return
  disconnectWired.add(sharedWorkerPort)
  let sent = false
  const release = (): void => {
    if (sent) return
    sent = true
    try {
      sharedWorkerPort.postMessage({ type: 'port.disconnect' })
    } catch {
      // The port is already closed — nothing left to release.
    }
  }
  target.addEventListener('pagehide', release)
  target.addEventListener('beforeunload', release)
  holdPageAliveLock(sharedWorkerPort)
}

/**
 * Hold a lock for the page's life and name it to the worker, which learns from
 * it that a destroyed or crashed page is gone: such a page runs neither
 * handler above (pageGoneWatch.ts).
 */
function holdPageAliveLock(sharedWorkerPort: MessagePort): void {
  const locks = globalThis.navigator?.locks
  if (!locks) return
  const lock = `${PAGE_ALIVE_LOCK_PREFIX}${globalThis.crypto.randomUUID()}`
  void locks
    .request(lock, () => {
      sharedWorkerPort.postMessage({ type: 'port.pageLock', lock })
      return new Promise<never>(() => {})
    })
    .catch(error => console.warn('[page-alive] holding the page lock failed:', error))
}

export function connectRuntimeOverSharedWorker(
  sharedWorkerPort: MessagePort,
  options: SharedWorkerConnectOptions,
): Promise<RuntimeConnection> {
  installPortDisconnectOnUnload(sharedWorkerPort)
  const port = attachRuntimePort(sharedWorkerPort, { homeDir: options.homeDir, panelId: options.panelId })
  const client: ClientDescriptor = {
    clientId: options.clientId ?? resolveRuntimeClientId(),
    kind: options.kind ?? 'desktop-shell',
    ...(options.displayName !== undefined ? { displayName: options.displayName } : {}),
    ...(options.build !== undefined ? { build: options.build } : {}),
    ...(options.panelId !== undefined ? { panelId: options.panelId } : {}),
  }
  return connectRuntime({
    transport: createMessagePortTransport(port, MESSAGE_PORT_TRANSPORT_LIMITS, {
      ...(options.worker !== undefined ? { worker: options.worker } : {}),
    }),
    client,
    ...(options.scopeCeiling !== undefined ? { scopeCeiling: options.scopeCeiling } : {}),
    requestTimeoutMs: options.requestTimeoutMs ?? 0,
    slowRequestNotice: {
      afterMs: SLOW_LOCAL_REQUEST_NOTICE_MS,
      report:
        options.onSlowRequest ??
        ((route, afterMs) => {
          // eslint-disable-next-line no-console
          console.warn(`[nexus] runtime request ${route} has had no answer for ${afterMs / 1000} s; still waiting`)
        }),
    },
    handshakeTimeoutMs: options.handshakeTimeoutMs,
  })
}
