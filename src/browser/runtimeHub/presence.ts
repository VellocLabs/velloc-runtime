/**
 * `presence` — which session each client is viewing (P-3): a set, at most one session per
 * connection, set only by that connection and removed when it goes away. Each
 * connection also reports when its person used the page, whether it is
 * visible and whether its window is active, which the render-cache policy
 * and the direct connections of shared models read as activity.
 */
import type { ConnectionInfo } from './types'
import { wireError } from '../runtimeProtocol'
import type { CapabilityRegistry } from './CapabilityRegistry'
import { DEFAULT_PANEL_ID } from './shellCapability'

export const PRESENCE_CAPABILITY = 'presence'

export type PresenceChange = {
  /** The session the connection now views (`null`: none). */
  viewing: string | null
  /** The session it viewed before, if different. */
  previous: string | null
}

/** `used`: a person used or showed/hid a page. `closed`: a connection went away. */
export type PresenceActivity = 'used' | 'closed'

/** A window page of the desktop shell: not a remote client, a capped port or a scoped one. */
export function isDesktopWindow(info: ConnectionInfo): boolean {
  return info.transport !== 'websocket' && info.scope.mode === 'full' && !info.delegated
}

export class PresenceTable {
  private readonly byConnection = new Map<string, string>()
  private readonly visibleByConnection = new Map<string, boolean>()
  private readonly activeByConnection = new Map<string, boolean>()
  /** Connections that reported over the network: pages on another machine. */
  private readonly remoteConnections = new Set<string>()
  private readonly activityListeners = new Set<(activity: PresenceActivity) => void>()
  /** By panel: what a desktop window viewed when it went away. */
  private readonly leftOpen = new Map<string, string>()

  constructor(private readonly onChange: (change: PresenceChange) => void = () => {}) {}

  /** What `connectionId` views now; returns whether anything changed. */
  set(connectionId: string, sessionId: string | null): boolean {
    const previous = this.byConnection.get(connectionId) ?? null
    if (previous === sessionId) return false
    if (sessionId === null) this.byConnection.delete(connectionId)
    else this.byConnection.set(connectionId, sessionId)
    this.onChange({ viewing: sessionId, previous })
    return true
  }

  /** The connection is gone: it views nothing. */
  remove(connectionId: string): void {
    this.set(connectionId, null)
    const reported = this.visibleByConnection.delete(connectionId)
    this.activeByConnection.delete(connectionId)
    this.remoteConnections.delete(connectionId)
    if (reported) this.emitActivity('closed')
  }

  /**
   * The desktop window of `panelId` is gone: what it viewed still counts as
   * viewed, so the session's turn ends are still acted on, until a window of
   * that panel views something again or another window page connects.
   */
  removeWindow(connectionId: string, panelId: string): void {
    const viewed = this.byConnection.get(connectionId)
    if (viewed !== undefined) this.leftOpen.set(panelId, viewed)
    this.remove(connectionId)
  }

  /**
   * A desktop window of `panelId` says what it views. A page that went away
   * never comes back under its panel id: a window opened after it takes over
   * from all of them.
   */
  reclaim(panelId: string): void {
    this.leftOpen.delete(panelId)
  }

  /** A desktop window page connected: what closed windows left open is its now. */
  windowOpened(): void {
    this.leftOpen.clear()
  }

  /**
   * `connectionId`'s person used its page, or its page was shown or hidden, or
   * its window gained or lost activation. A client that does not report
   * `active` counts as active while visible. `remote`: the page is on another
   * machine.
   */
  reportActivity(connectionId: string, visible: boolean, active: boolean = visible, remote = false): void {
    this.visibleByConnection.set(connectionId, visible)
    this.activeByConnection.set(connectionId, active)
    if (remote) this.remoteConnections.add(connectionId)
    else this.remoteConnections.delete(connectionId)
    this.emitActivity('used')
  }

  /** Some connection last reported its page visible. */
  anyVisible(): boolean {
    for (const visible of this.visibleByConnection.values()) if (visible) return true
    return false
  }

  /** Some connection last reported its window active. */
  anyActive(): boolean {
    for (const active of this.activeByConnection.values()) if (active) return true
    return false
  }

  /** Some page on this machine last reported itself visible. */
  anyLocalVisible(): boolean {
    for (const [id, visible] of this.visibleByConnection) if (visible && !this.remoteConnections.has(id)) return true
    return false
  }

  /** Some page on this machine last reported its window active. */
  anyLocalActive(): boolean {
    for (const [id, active] of this.activeByConnection) if (active && !this.remoteConnections.has(id)) return true
    return false
  }

  onActivity(listener: (activity: PresenceActivity) => void): () => void {
    this.activityListeners.add(listener)
    return () => {
      this.activityListeners.delete(listener)
    }
  }

  private emitActivity(activity: PresenceActivity): void {
    for (const listener of [...this.activityListeners]) {
      try {
        listener(activity)
      } catch (error) {
        console.warn('[presence] an activity listener failed:', error)
      }
    }
  }

  isViewed(sessionId: string): boolean {
    for (const viewed of this.byConnection.values()) if (viewed === sessionId) return true
    for (const viewed of this.leftOpen.values()) if (viewed === sessionId) return true
    return false
  }

  viewedSessions(): ReadonlySet<string> {
    return new Set(this.byConnection.values())
  }
}

export type SetViewingPayload = { sessionId: string | null }

function isSetViewingPayload(value: unknown): value is SetViewingPayload {
  if (!value || typeof value !== 'object') return false
  const sessionId = (value as { sessionId?: unknown }).sessionId
  return sessionId === null || (typeof sessionId === 'string' && sessionId.length > 0)
}

export type ReportActivityPayload = { visible: boolean; active?: boolean }

function isReportActivityPayload(value: unknown): value is ReportActivityPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (!Object.keys(record).every(key => key === 'visible' || key === 'active')) return false
  if (typeof record.visible !== 'boolean') return false
  return record.active === undefined || typeof record.active === 'boolean'
}

/**
 * `presence.setViewing { sessionId | null }` — `observe`: saying what you look
 * at changes nothing but who is told about it. A scoped connection may only
 * name a session inside its scope.
 *
 * `presence.reportActivity { visible, active? }` — `observe`: it says
 * that the person is there, and carries no session.
 */
export function registerPresenceCapability(registry: CapabilityRegistry, table: PresenceTable): void {
  registry.registerCapability({
    cap: PRESENCE_CAPABILITY,
    actions: {
      setViewing: { scope: 'observe', guard: isSetViewingPayload },
      reportActivity: { scope: 'observe', guard: isReportActivityPayload },
    },
    handle: async request => {
      if (request.route.act === 'reportActivity') {
        const { visible, active } = request.payload as ReportActivityPayload
        table.reportActivity(
          request.conn.connectionId,
          visible,
          active ?? visible,
          request.conn.transport === 'websocket',
        )
        return undefined
      }
      if (request.route.act !== 'setViewing') {
        throw wireError('unknown_route', `presence has no action '${request.route.act}'`)
      }
      const { sessionId } = request.payload as SetViewingPayload
      // Viewing nothing is always allowed; naming a session is judged like any
      // session-bound action (not `sessionOf`, which would refuse the `null`).
      const sessions = request.conn.scope.sessions
      if (sessionId !== null && sessions !== 'all' && !sessions.includes(sessionId)) {
        throw wireError('forbidden_scope', `session '${sessionId}' is outside this connection's sessions`)
      }
      if (isDesktopWindow(request.conn)) table.reclaim(request.conn.panelId ?? DEFAULT_PANEL_ID)
      table.set(request.conn.connectionId, sessionId)
      return undefined
    },
  })
}
