import { DirectPortBridgeTransport } from '../bridge/DirectPortBridgeTransport'
import type {
  BridgeEventEnvelope,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from '../bridge/browserBridgeProtocol'
import type {
  AgentWorkerInboundMessage,
} from './workerProtocol'
import { NEXUS_DIRECT_BRIDGE_CAPABILITIES } from '../bridge/directBridgeCapabilities'

type BridgeRequestWorker = {
  receiveFrame(message: AgentWorkerInboundMessage): Promise<void>
}

/**
 * Host events that arrive at any time (file watch, WebSocket, alarm): delivered to EVERY session (each
 * wrapper keeps only its own ids) and skipped by the per-session forwarders.
 */
export const BROADCAST_HOST_EVENT_ROUTES: ReadonlySet<string> = new Set([
  'fs.onChange',
  'network.onWsMessage',
  'network.onWsClose',
  'alarms.onAlarm',
])

export function isBroadcastHostEvent(event: BridgeEventEnvelope): boolean {
  return BROADCAST_HOST_EVENT_ROUTES.has(
    `${event.route.capability}.${String(event.route.action)}`,
  )
}

export interface BridgeRequestRouterHost {
  getSessionWorker(sessionId: string): BridgeRequestWorker | undefined
  /** Every live session, for the broadcast host events. */
  listSessionIds(): Iterable<string>
  onDirectTransportChanged(
    transport: DirectPortBridgeTransport | null,
  ): void
  /**
   * Whether any session runs a turn now or waits on the person mid-turn; a runtime host page's port
   * that arrives then waits until this is false.
   */
  hasLiveTurn?(): boolean
}

const PENDING_HOST_PORT_RECHECK_MS = 2000

type SessionEventForwarder = {
  inFlightRequests: number
  unsubscribe?: () => void
}

/**
 * Security: owns the runtime's host port and routes its sessions' host calls onto it; no call is
 * handed to a client to execute. A call the port does not serve fails at once. One event subscription
 * per session per port is shared by its concurrent requests. A replaced port drains the calls already
 * pending on it (P-3).
 */
const MODEL_STREAM_FOLLOW_UPS: ReadonlySet<string> = new Set(['rawStreamRead', 'rawStreamCancel'])

export class BridgeRequestRouter {
  private directTransport: DirectPortBridgeTransport | null = null
  /** The current host port when the runtime host page owns it, else null. */
  private runtimeHostPort: MessagePort | null = null
  /** The latest window's port, held unused while the runtime host page's port is live. */
  private standbyWindowPort: MessagePort | null = null
  /** A runtime host page's port that arrived during a turn, adopted at the next idle point. */
  private pendingRuntimeHostPort: MessagePort | null = null
  private pendingRecheck: ReturnType<typeof setInterval> | null = null
  /** The live window's port, watched so a pending runtime host page's port takes over if it closes. */
  private liveWindowPort: MessagePort | null = null
  private unsubscribeBroadcastEvents: (() => void) | null = null
  private readonly sessionEventForwarders = new Map<
    DirectPortBridgeTransport,
    Map<string, SessionEventForwarder>
  >()

  /** The port each open model stream was opened on: the host knows the stream on that
   *  connection only, so its reads and its cancel go there. */
  private readonly streamTransports = new Map<string, DirectPortBridgeTransport>()

  constructor(private readonly host: BridgeRequestRouterHost) {}

  getDirectTransport(): DirectPortBridgeTransport | null {
    return this.directTransport
  }

  private forwardResponse(requestSessionId: string, payload: unknown): void {
    this.sendToWorker(requestSessionId, {
      type: 'worker.bridgeResponse',
      payload,
    } as AgentWorkerInboundMessage)
  }

  routeRequest(sessionId: string, payload: unknown): void {
    const request = payload as BrowserBridgeRequest
    const streamTransport = this.transportOfOpenStream(request)
    if (streamTransport) {
      this.routeDirectRequest(sessionId, request, streamTransport, true)
      return
    }
    const directTransport = this.directTransport
    if (
      directTransport &&
      NEXUS_DIRECT_BRIDGE_CAPABILITIES.has(request.route.capability)
    ) {
      this.routeDirectRequest(sessionId, request, directTransport)
      return
    }

    // Never leave the worker-side bridge promise parked when no route exists.
    this.forwardResponse(sessionId, {
      id: request.id,
      route: request.route,
      ok: false,
      error: {
        code: 'bridge_transport_error',
        message: directTransport
          ? `The host bridge port does not serve '${request.route.capability}'.`
          : 'No host bridge port is attached.',
      },
    } as BrowserBridgeResponse)
  }

  /**
   * `bridge.setPort`: the host's port for the runtime. A later one replaces it, with one exception:
   * while a port from the runtime host page is live, a window's port is held on standby instead, so
   * no window's reload or exit takes the runtime's host calls with it. When the runtime host page's
   * port closes, the standby port takes over; with none, the transport is detached so host calls
   * fail at once instead of waiting on a dead port.
   *
   * A runtime host page's port that arrives while a window's port is live and a turn runs is held
   * until no session runs a turn: each port has its own host-side tool session registry, so a swap
   * mid-turn would strand the turn's browser tool state on the old port (F-21). A window's port
   * that arrives while one is held means the window reloaded and its registry is gone: the held
   * port takes over then, and the new window's port goes on standby.
   */
  setHostPort(port: MessagePort, opts: { fromRuntimeHost?: boolean } = {}): void {
    if (opts.fromRuntimeHost && this.directTransport && !this.runtimeHostPort && this.host.hasLiveTurn?.()) {
      this.holdRuntimeHostPort(port)
      return
    }
    if (!opts.fromRuntimeHost && this.pendingRuntimeHostPort) {
      this.adoptRuntimeHostPort(this.pendingRuntimeHostPort)
    }
    if (!opts.fromRuntimeHost && this.runtimeHostPort) {
      this.standbyWindowPort?.close()
      this.standbyWindowPort = port
      if (typeof port.addEventListener === 'function') {
        port.addEventListener(
          'close',
          () => {
            if (this.standbyWindowPort === port) this.standbyWindowPort = null
          },
          { once: true },
        )
      }
      return
    }
    if (opts.fromRuntimeHost) {
      this.adoptRuntimeHostPort(port)
      return
    }
    this.attachWindowPort(port)
  }

  /**
   * Called when a session's turn may have ended: a held runtime host page's port is adopted once no
   * session runs a turn.
   */
  onSessionIdle(): void {
    const pending = this.pendingRuntimeHostPort
    if (!pending || this.host.hasLiveTurn?.()) return
    this.adoptRuntimeHostPort(pending)
  }

  private holdRuntimeHostPort(port: MessagePort): void {
    const previous = this.pendingRuntimeHostPort
    this.pendingRuntimeHostPort = port
    if (previous && previous !== port) previous.close()
    if (typeof port.addEventListener === 'function') {
      port.addEventListener(
        'close',
        () => {
          if (this.pendingRuntimeHostPort !== port) return
          this.pendingRuntimeHostPort = null
          this.stopPendingRecheck()
        },
        { once: true },
      )
    }
    // Backs up `onSessionIdle` for a busy session that closes without a status change.
    // Backs up `onSessionIdle` for a session that leaves its turn without a status change.
    this.pendingRecheck ??= setInterval(() => this.onSessionIdle(), PENDING_HOST_PORT_RECHECK_MS)
  }

  private stopPendingRecheck(): void {
    if (this.pendingRecheck === null) return
    clearInterval(this.pendingRecheck)
    this.pendingRecheck = null
  }

  private adoptRuntimeHostPort(port: MessagePort): void {
    const pending = this.pendingRuntimeHostPort
    this.pendingRuntimeHostPort = null
    if (pending && pending !== port) pending.close()
    this.stopPendingRecheck()
    this.standbyWindowPort?.close()
    this.standbyWindowPort = null
    this.liveWindowPort = null
    this.runtimeHostPort = port
    if (typeof port.addEventListener === 'function') {
      port.addEventListener('close', () => this.runtimeHostPortClosed(port), { once: true })
    }
    this.attachTransport(port)
  }

  private attachWindowPort(port: MessagePort): void {
    this.runtimeHostPort = null
    this.liveWindowPort = port
    if (typeof port.addEventListener === 'function') {
      port.addEventListener('close', () => this.liveWindowPortClosed(port), { once: true })
    }
    this.attachTransport(port)
  }

  /** The live window's port closed while a runtime host page's port was held: that one takes over now. */
  private liveWindowPortClosed(port: MessagePort): void {
    if (this.liveWindowPort !== port) return
    this.liveWindowPort = null
    const pending = this.pendingRuntimeHostPort
    if (pending) this.adoptRuntimeHostPort(pending)
  }

  private runtimeHostPortClosed(port: MessagePort): void {
    if (this.runtimeHostPort !== port) return
    this.runtimeHostPort = null
    const standby = this.standbyWindowPort
    this.standbyWindowPort = null
    // The closed port can no longer answer: fail its pending calls now.
    this.unsubscribeBroadcastEvents?.()
    this.unsubscribeBroadcastEvents = null
    this.directTransport?.dispose()
    if (standby) {
      this.attachWindowPort(standby)
      return
    }
    this.directTransport = null
    this.host.onDirectTransportChanged(null)
  }

  private attachTransport(port: MessagePort): void {
    this.unsubscribeBroadcastEvents?.()
    this.directTransport?.retire()
    const transport = new DirectPortBridgeTransport({ port })
    this.directTransport = transport
    this.unsubscribeBroadcastEvents = transport.subscribeEvents(event => {
      // (`shell.onExit` is no longer consumed: the background-shell registry
      // moved into the worker and polls its persistent children.)
      if (isBroadcastHostEvent(event)) {
        for (const sessionId of Array.from(this.host.listSessionIds())) {
          this.sendToWorker(sessionId, {
            type: 'worker.bridgeEvent',
            payload: event,
          })
        }
      }
    })
    this.host.onDirectTransportChanged(transport)
  }

  private routeDirectRequest(
    sessionId: string,
    request: BrowserBridgeRequest,
    transport: DirectPortBridgeTransport,
    forHeldHandle = false,
  ): void {
    this.acquireSessionEventForwarder(sessionId, transport)
    void transport
      .request(request, { forHeldHandle })
      .then(response => {
        this.trackModelStream(request, response, transport)
        this.forwardResponse(sessionId, response)
      })
      .catch(error => {
        this.forwardResponse(sessionId, {
          id: request.id,
          route: request.route,
          ok: false,
          error: {
            code: 'bridge_transport_error',
            message:
              error instanceof Error
                ? error.message
                : 'Unknown direct bridge error',
          },
        } as BrowserBridgeResponse)
      })
      .finally(() => {
        this.releaseSessionEventForwarder(sessionId, transport)
      })
  }

  private transportOfOpenStream(request: BrowserBridgeRequest): DirectPortBridgeTransport | undefined {
    const action = String(request.route.action)
    if (request.route.capability !== 'model' || !MODEL_STREAM_FOLLOW_UPS.has(action)) return undefined
    const streamId = (request.payload as { streamId?: unknown } | undefined)?.streamId
    return typeof streamId === 'string' ? this.streamTransports.get(streamId) : undefined
  }

  /** Follows a stream from its open to its end (a read that says `done` or fails, or its
   *  cancel) and then releases the handle its opening port held for it. */
  private trackModelStream(
    request: BrowserBridgeRequest,
    response: BrowserBridgeResponse,
    transport: DirectPortBridgeTransport,
  ): void {
    if (request.route.capability !== 'model') return
    const action = String(request.route.action)
    const result = (response.ok ? response.result : undefined) as { streamId?: unknown; done?: unknown } | undefined
    if (action === 'rawStreamOpen') {
      if (!response.ok) return
      // The port holds a handle for every opened stream; one that cannot be followed ends here.
      if (typeof result?.streamId !== 'string' || this.streamTransports.has(result.streamId)) {
        transport.releaseHandle()
        return
      }
      this.streamTransports.set(result.streamId, transport)
      return
    }
    if (!MODEL_STREAM_FOLLOW_UPS.has(action)) return
    if (action === 'rawStreamRead' && response.ok && result?.done !== true) return
    const streamId = (request.payload as { streamId?: unknown } | undefined)?.streamId
    if (typeof streamId !== 'string' || this.streamTransports.get(streamId) !== transport) return
    this.streamTransports.delete(streamId)
    transport.releaseHandle()
  }

  private acquireSessionEventForwarder(
    sessionId: string,
    transport: DirectPortBridgeTransport,
  ): void {
    let forwarders = this.sessionEventForwarders.get(transport)
    if (!forwarders) {
      forwarders = new Map()
      this.sessionEventForwarders.set(transport, forwarders)
    }
    const existing = forwarders.get(sessionId)
    if (existing) {
      existing.inFlightRequests += 1
      return
    }
    const forwarder: SessionEventForwarder = {
      inFlightRequests: 1,
    }
    forwarder.unsubscribe = transport.subscribeEvents?.(event => {
      // Already delivered to every session by the port-wide subscription.
      if (isBroadcastHostEvent(event)) {
        return
      }
      this.sendToWorker(sessionId, {
        type: 'worker.bridgeEvent',
        payload: event,
      })
    })
    forwarders.set(sessionId, forwarder)
  }

  private releaseSessionEventForwarder(
    sessionId: string,
    transport: DirectPortBridgeTransport,
  ): void {
    const forwarders = this.sessionEventForwarders.get(transport)
    const forwarder = forwarders?.get(sessionId)
    if (!forwarders || !forwarder) {
      return
    }
    forwarder.inFlightRequests -= 1
    if (forwarder.inFlightRequests > 0) {
      return
    }
    forwarder.unsubscribe?.()
    forwarders.delete(sessionId)
    if (forwarders.size === 0) {
      this.sessionEventForwarders.delete(transport)
    }
  }

  private sendToWorker(
    sessionId: string,
    message: AgentWorkerInboundMessage,
  ): void {
    const worker = this.host.getSessionWorker(sessionId)
    if (worker) {
      void worker.receiveFrame(message)
    }
  }
}
