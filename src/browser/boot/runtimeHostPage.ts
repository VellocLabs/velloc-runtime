/**
 * Contract: the runtime host page is the one guest of the desktop shell's runtime host page: this
 * same document, marked `#role=runtime-host`. It renders nothing. Its renderer is the runtime's:
 * the SharedWorker runs here whichever document asked for it first, and this page gives the
 * worker what only a document can: the host's bridge port, the frames that spawn mod and
 * run_js workers, and the direct connections of model sharing. A window's page can then be reloaded
 * or destroyed without touching the runtime.
 * The mark travels in the fragment only, so both documents stay one HTTP-cache entry and name the
 * same worker script. (P-2)
 */
import { isTrustedHostOrigin } from './hostTheme'
import { takeHeldHostInit, type HostInitMessage } from './hostInitInbox'
import { holdRuntimeKeepAliveLock } from './runtimeKeepAlive'
import { normalizeHostFacts } from '../bridge/hostFacts'
import type { SharedWorkerInboundMessage } from '../worker/sharedWorkerProtocol'

/** Fragment parameter and value that mark the runtime host page. */
export const RUNTIME_HOST_ROLE_PARAM = 'role'
export const RUNTIME_HOST_ROLE = 'runtime-host'

/** Whether `hash` (a `location.hash`, with or without the `#`) marks the runtime host page. */
export function isRuntimeHostPage(hash: string | null | undefined): boolean {
  if (!hash) return false
  try {
    const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
    return params.get(RUNTIME_HOST_ROLE_PARAM) === RUNTIME_HOST_ROLE
  } catch {
    return false
  }
}

/** `sessionStorage`, which lasts as long as the shell keeps this page: a runtime used that the app started. */
const APP_START_USED_KEY = 'nexus.appStartUsed'

/**
 * Whether the app started and no runtime of this page used that yet: a page that loads again, after its runtime ended or
 * was replaced, says so only while it was not. False where that cannot be kept.
 */
export function isAppStart(storage?: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    const kept = storage ?? globalThis.sessionStorage
    if (kept.getItem(APP_START_USED_KEY) === '1') return false
    kept.setItem(APP_START_USED_KEY, '0')
    return true
  } catch {
    return false
  }
}

export function markAppStartUsed(storage: Pick<Storage, 'setItem'> = globalThis.sessionStorage): void {
  storage.setItem(APP_START_USED_KEY, '1')
}

/** The page's end of the SharedWorker: where the runtime host hands things over. */
export type RuntimeHostWorkerPort = {
  postMessage(message: SharedWorkerInboundMessage, transfer: Transferable[]): void
  addEventListener?(type: 'message', listener: (event: MessageEvent) => void): void
}

export type RuntimeHostPageDeps = {
  /** The page's port to the runtime SharedWorker. */
  workerPort: RuntimeHostWorkerPort
  /** Installs the sandboxed worker spawner on the window end of a control channel. */
  installKernelHost: (controlPort: MessagePort) => unknown
  /** Holds direct connections between two computers for the runtime (F-47). */
  serveDirect?: (port: MessagePort) => unknown
  /** Raises the desktop's toasts over the page's own host port (runtimeHostToasts.ts). */
  serveToasts?: (hostPort: MessagePort, e2eTestSurfaces: boolean) => void
  /** Where the shell's handshake messages arrive; the window by default. */
  target?: Pick<typeof globalThis, 'addEventListener' | 'removeEventListener'>
  holdLock?: () => boolean
  /** Whether the app started, and that it was used; kept in the session storage by default. */
  appStart?: { is(): boolean; use(): void }
  isTrustedOrigin?: (origin: string) => boolean
  /** A `nexus-init` that came before this page listened; the boot inbox by default. */
  takeEarlyInit?: () => HostInitMessage | null
}

/**
 * Run the runtime host page: hold the keep-alive lock, attach the worker spawner as the runtime
 * host's control port, then answer the shell's handshake and hand the worker its bridge port.
 * Resolves once the port is handed over.
 *
 * Security: only a trusted shell origin is answered, and the bridge ports are accepted only from
 * the window and origin that sent `nexus-init`.
 */
export function runRuntimeHostPage(deps: RuntimeHostPageDeps): Promise<void> {
  const target = deps.target ?? globalThis
  const trusted = deps.isTrustedOrigin ?? isTrustedHostOrigin
  const appStart = deps.appStart ?? { is: isAppStart, use: markAppStartUsed }
  ;(deps.holdLock ?? holdRuntimeKeepAliveLock)()
  deps.workerPort.addEventListener?.('message', event => {
    if ((event.data as { type?: unknown } | null)?.type === 'port.appStartUsed') appStart.use()
  })

  const control = new MessageChannel()
  deps.workerPort.postMessage(
    { type: 'workerHost.attachControlPort', role: RUNTIME_HOST_ROLE },
    [control.port2],
  )
  deps.installKernelHost(control.port1)
  if (deps.serveDirect) {
    const direct = new MessageChannel()
    deps.workerPort.postMessage({ type: 'workerHost.attachDirectPort' }, [direct.port2])
    deps.serveDirect(direct.port1)
  }

  return new Promise(resolve => {
    let shell: { source: MessageEventSource; origin: string } | null = null
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; nexus?: unknown } | null
      if (!shell) {
        if (data?.type !== 'nexus-init' || data.nexus !== true || !event.source) return
        if (!trusted(event.origin)) return
        shell = { source: event.source, origin: event.origin }
        try {
          ;(event.source as WindowProxy).postMessage({ type: 'nexus-init-ack' }, event.origin)
        } catch {
          // The shell went away; a reload of this page starts over.
        }
        return
      }
      if (
        event.source !== shell.source ||
        event.origin !== shell.origin ||
        data?.type !== 'nexus-bridge-bootstrap' ||
        data.nexus !== true ||
        !event.ports ||
        event.ports.length < 2
      ) {
        return
      }
      target.removeEventListener('message', onMessage as EventListener)
      // The page's own host port serves toasts and nothing else.
      const pagePort = event.ports[0]
      const manifest = (data as { manifest?: unknown }).manifest
      const hostFacts = normalizeHostFacts(
        manifest && typeof manifest === 'object'
          ? (manifest as { hostEnvironment?: unknown }).hostEnvironment
          : undefined,
      )
      deps.workerPort.postMessage(
        {
          type: 'bridge.setPort',
          owner: RUNTIME_HOST_ROLE,
          ...(appStart.is() ? { appStarted: true } : {}),
          ...(hostFacts ? { hostFacts } : {}),
        },
        [event.ports[1]],
      )
      if (deps.serveToasts) {
        const surfaces = (manifest as { e2eTestSurfaces?: unknown } | undefined)?.e2eTestSurfaces === true
        deps.serveToasts(pagePort, surfaces)
      }
      else pagePort.close()
      resolve()
    }
    target.addEventListener('message', onMessage as EventListener)
    const early = (deps.takeEarlyInit ?? takeHeldHostInit)()
    if (early) onMessage(early as MessageEvent)
  })
}
