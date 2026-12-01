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
}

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
export class BridgeRequestRouter {
  private directTransport: DirectPortBridgeTransport | null = null
  /** The current host port when the runtime host page owns it, else null. */
  private runtimeHostPort: MessagePort | null = null
  /** The latest window's port, held unused while the runtime host page's port is live. */
  private standbyWindowPort: MessagePort | null = null
  private unsubscribeBroadcastEvents: (() => void) | null = null
  private readonly sessionEventForwarders = new Map<
    DirectPortBridgeTransport,
    Map<string, SessionEventForwarder>
  >()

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
   */
  setHostPort(port: MessagePort, opts: { fromRuntimeHost?: boolean } = {}): void {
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
      this.standbyWindowPort?.close()
      this.standbyWindowPort = null
    }
    this.runtimeHostPort = opts.fromRuntimeHost ? port : null
    if (opts.fromRuntimeHost && typeof port.addEventListener === 'function') {
      port.addEventListener('close', () => this.runtimeHostPortClosed(port), { once: true })
    }
    this.attachTransport(port)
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
      this.attachTransport(standby)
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
  ): void {
    this.acquireSessionEventForwarder(sessionId, transport)
    void transport
      .request(request)
      .then(response => {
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
