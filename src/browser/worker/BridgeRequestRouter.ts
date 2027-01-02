import { DirectPortBridgeTransport } from '../bridge/DirectPortBridgeTransport'
import type {
  BridgeEventEnvelope,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
} from '../bridge/browserBridgeProtocol'
import type {
  AgentWorkerInboundMessage,
} from './workerProtocol'
import { NEXUS_DIRECT_BRIDGE_CAPABILITIES, isRuntimeOnlyRequest } from '../bridge/directBridgeCapabilities'
import { isRenderCacheAppActiveEvent } from '../../renderCache/runtimeRenderCache'
import { watchHostPort } from './hostPortWatch'

type BridgeRequestWorker = {
  receiveFrame(message: AgentWorkerInboundMessage): Promise<void>
}

/**
 * Host events that arrive at any time (file watch, WebSocket, alarm): delivered to EVERY session (each
 * wrapper keeps only its own ids) and skipped by the per-session forwarders.
 */
type HostEventRoute = readonly [capability: string, action: string]

const BROADCAST_HOST_EVENTS: readonly HostEventRoute[] = [
  ['fs', 'onChange'],
  ['network', 'onWsMessage'],
  ['network', 'onWsClose'],
  ['alarms', 'onAlarm'],
]

export const BROADCAST_HOST_EVENT_ROUTES: ReadonlySet<string> = new Set(
  BROADCAST_HOST_EVENTS.map(([capability, action]) => `${capability}.${action}`),
)

/** Host events the runtime hub reads from the transport itself; no session receives them. */
const HUB_HOST_EVENTS: readonly HostEventRoute[] = [
  ['remoteAccess', 'onStatusChanged'],
  ['confinement', 'onWorkspaceProgress'],
  ['browserView', 'onFrame'],
  ['browserView', 'onEnded'],
  ['appInfo', 'onShareInviteArrived'],
  ['appInfo', 'onAccountLinkArrived'],
  ['deviceKey', 'onChanged'],
]

const NON_FORWARDED_HOST_EVENTS: readonly HostEventRoute[] = [
  ...BROADCAST_HOST_EVENTS,
  ...HUB_HOST_EVENTS,
]

function matchesHostEvent(event: BridgeEventEnvelope, [capability, action]: HostEventRoute): boolean {
  return event.route.capability === capability && event.route.action === action
}

export function isBroadcastHostEvent(event: BridgeEventEnvelope): boolean {
  return BROADCAST_HOST_EVENTS.some(route => matchesHostEvent(event, route))
}

function isNonForwardedHostEvent(event: BridgeEventEnvelope): boolean {
  return isRenderCacheAppActiveEvent(event.route)
    || NON_FORWARDED_HOST_EVENTS.some(route => matchesHostEvent(event, route))
}

export interface BridgeRequestRouterHost {
  getSessionWorker(sessionId: string): BridgeRequestWorker | undefined
  /** Every live session, for the broadcast host events. */
  listSessionIds(): Iterable<string>
  onDirectTransportChanged(
    transport: DirectPortBridgeTransport | null,
  ): void
  /** The host stopped serving the live port; a spare one takes over next. */
  onHostPortDead?(): void
  /**
   * Whether any session runs a turn now or waits on the person mid-turn; a runtime host page's port
   * that arrives then waits until this is false.
   */
  hasLiveTurn?(): boolean
  /** Whether any session runs a turn now; one that waits on the person does not count. */
  hasRunningTurn?(): boolean
}

const PENDING_HOST_PORT_RECHECK_MS = 2000
const PAGE_HOLD_RECHECK_MS = 2000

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
  /** A runtime host page's port that arrived during a turn, adopted at the next idle point. */
  private pendingRuntimeHostPort: MessagePort | null = null
  private pendingRecheck: ReturnType<typeof setInterval> | null = null
  /** The live window's port, watched so a pending runtime host page's port takes over if it closes. */
  private liveWindowPort: MessagePort | null = null
  /** The window's port whose page was asked to stay, or null. */
  private heldWindowPort: MessagePort | null = null
  private holdRecheck: ReturnType<typeof setInterval> | null = null
  private readonly holdPageOf = new WeakMap<MessagePort, (held: boolean) => void>()
  private unsubscribeBroadcastEvents: (() => void) | null = null
  private readonly transportOf = new WeakMap<MessagePort, DirectPortBridgeTransport>()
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
    const isRefused = isRuntimeOnlyRequest(request)
    if (
      directTransport &&
      !isRefused &&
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
        message: !directTransport
          ? 'No host bridge port is attached.'
          : isRefused
            ? `The host bridge port does not serve this '${request.route.capability}.${request.route.action}' to a session.`
            : `The host bridge port does not serve '${request.route.capability}'.`,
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
   *
   * `holdPage` asks the window page behind `port` to outlive its window (true) or lets it go: held
   * while its port is the live one and any session runs a turn, not one waiting on the person (P-2).
   */
  setHostPort(
    port: MessagePort,
    opts: { fromRuntimeHost?: boolean; holdPage?: (held: boolean) => void } = {},
  ): void {
    if (opts.holdPage) this.holdPageOf.set(port, opts.holdPage)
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

  /** Called on every session status change: a turn may have started or ended. */
  onSessionStatusChanged(): void {
    this.onSessionIdle()
    this.syncWindowPageHold()
  }

  private syncWindowPageHold(): void {
    const wanted = this.liveWindowPort && this.host.hasRunningTurn?.() ? this.liveWindowPort : null
    const held = this.heldWindowPort
    if (wanted === held) return
    this.heldWindowPort = wanted
    if (held) this.holdPageOf.get(held)?.(false)
    if (wanted) this.holdPageOf.get(wanted)?.(true)
    if (this.holdRecheck !== null) clearInterval(this.holdRecheck)
    // A session removed mid-turn ends it without a status change.
    this.holdRecheck = wanted ? setInterval(() => this.syncWindowPageHold(), PAGE_HOLD_RECHECK_MS) : null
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

  /**
   * Contract: the page that sent `port` is gone, which the port itself may never report. A window's
   * live port is given up at once. The runtime host page's is used on while the host answers on it,
   * which bridges the time until a page loaded in its place sends a new one, and is given up when
   * the host falls silent. So is a replaced port with calls still pending.
   */
  pagePortGone(port: MessagePort): void {
    if (this.standbyWindowPort === port) {
      this.standbyWindowPort = null
      port.close()
      return
    }
    if (this.pendingRuntimeHostPort === port) {
      this.pendingRuntimeHostPort = null
      this.stopPendingRecheck()
      port.close()
      return
    }
    const transport = this.transportOf.get(port)
    this.liveWindowPortClosed(port)
    if (transport) void watchHostPort(transport, () => this.hostPortSilent(port, transport))
  }

  private hostPortSilent(port: MessagePort, transport: DirectPortBridgeTransport): void {
    if (this.runtimeHostPort === port) this.runtimeHostPortClosed(port)
    else transport.endInFavourOf(this.directTransport)
  }

  /**
   * The live window's port closed: a held runtime host page's port takes over now; with none held,
   * there is no host port until the next one attaches.
   */
  private liveWindowPortClosed(port: MessagePort): void {
    if (this.liveWindowPort !== port) return
    this.liveWindowPort = null
    const pending = this.pendingRuntimeHostPort
    if (pending) {
      this.adoptRuntimeHostPort(pending)
      return
    }
    this.unsubscribeBroadcastEvents?.()
    this.unsubscribeBroadcastEvents = null
    this.directTransport?.dispose()
    this.directTransport = null
    this.host.onDirectTransportChanged(null)
    this.syncWindowPageHold()
  }

  private runtimeHostPortClosed(port: MessagePort): void {
    if (this.runtimeHostPort !== port) return
    this.runtimeHostPort = null
    const standby = this.standbyWindowPort
    this.standbyWindowPort = null
    // The closed port can no longer answer: end its pending calls now.
    const ended = this.directTransport
    if (standby) {
      this.host.onHostPortDead?.()
      // Ended below, not retired: its older reads go before the calls it holds.
      this.directTransport = null
      this.attachWindowPort(standby)
      ended?.endInFavourOf(this.directTransport)
      return
    }
    this.unsubscribeBroadcastEvents?.()
    this.unsubscribeBroadcastEvents = null
    ended?.dispose()
    this.directTransport = null
    this.host.onDirectTransportChanged(null)
  }

  private attachTransport(port: MessagePort): void {
    this.unsubscribeBroadcastEvents?.()
    const transport = new DirectPortBridgeTransport({ port })
    this.directTransport?.retire(transport)
    this.directTransport = transport
    this.transportOf.set(port, transport)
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
    this.syncWindowPageHold()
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
      // Already delivered to every session by the port-wide subscription, or read by the hub itself.
      if (isNonForwardedHostEvent(event)) {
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
