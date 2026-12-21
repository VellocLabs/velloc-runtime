/**
 * Tab pictures for a paired device on the runtime protocol (F-24); shapes and scopes in
 * `browserView/browserViewProtocol.ts`. The runtime holds the host streams: one per tab however many
 * devices watch it, started on the first watch and stopped with the last. Makes no host call until the
 * manifest advertises `browserView` (`setSupported(true)`). Security: a watch is refused while the
 * desktop has the view off, for a session the connection may not see, or for a tab that session does
 * not own; switching the view off ends every watch.
 */
import { wireError, type TopicId } from '../runtimeProtocol'
import {
  BROWSER_VIEW_ACTION_SCOPES,
  BROWSER_VIEW_CAPABILITY,
  BROWSER_VIEW_CONFIG_EVENT,
  BROWSER_VIEW_CONFIG_TOPIC,
  BROWSER_VIEW_ENDED_EVENT,
  BROWSER_VIEW_FRAME_EVENT,
  BROWSER_VIEW_MAX_WATCHES_PER_CONNECTION,
  BROWSER_VIEW_TABS_EVENT,
  BROWSER_VIEW_TOPIC_SCOPE,
  browserViewFramesTopic,
  browserViewTabsTopic,
  isBrowserViewSetEnabledPayload,
  isBrowserViewUnwatchPayload,
  isBrowserViewWatchPayload,
  sessionOfBrowserViewTabsTopic,
  sessionOfBrowserViewWatchPayload,
  toBrowserViewTabs,
  watchOfBrowserViewFramesTopic,
  type BrowserViewConfig,
  type BrowserViewEndReason,
  type BrowserViewFrame,
  type BrowserViewSetEnabledPayload,
  type BrowserViewTab,
  type BrowserViewTabsState,
  type BrowserViewUnwatchPayload,
  type BrowserViewWatchPayload,
  type BrowserViewWatchResult,
} from '../../browserView/browserViewProtocol'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { ConnectionInfo, HostBridge, SnapshotPage, TopicProvider } from './types'

type HostEvent = { route: { capability: string; action: string }; payload: unknown }

export type BrowserViewCapabilityOptions = {
  /** Lazily read: the direct bridge may connect after construction. */
  host(): HostBridge | null
  /** Host-pushed events on the current bridge (`browserView.onFrame`, `browser.sessionTabListChanged`). */
  subscribeEvents?(handler: (event: HostEvent) => void): () => void
  /** The `remoteBrowserView` user setting. */
  readEnabled(): Promise<boolean>
  writeEnabled(enabled: boolean): Promise<void>
  /** Default: a random id. */
  newWatchId?(): string
  /** The least time between two acknowledged frames of one stream. Default 100 ms (at most ten a second). */
  minFrameIntervalMs?: number
  /** Default: the global timers. */
  setTimer?(run: () => void, ms: number): unknown
  now?(): number
}

export type BrowserViewController = {
  /** The manifest gate. `true` subscribes to the host's events; `false` ends every watch. */
  setSupported(supported: boolean): void
  /** The host bridge was replaced: its streams are gone with the old one. */
  bridgeChanged(): void
  /** A connection closed: its watches end. */
  connectionClosed(connectionId: string): void
  dispose(): void
}

type Watch = { watchId: string; connectionId: string; sessionId: string; tabId: number }

type Stream = {
  key: string
  sessionId: string
  tabId: number
  streamId: number | null
  /** The host start in flight; a watch that joins waits on it. */
  starting: Promise<void> | null
  /** Watches waiting on `starting`: the stream is not dropped while any wait. */
  joining: number
  watchers: Set<string>
  lastFrame: BrowserViewFrame | null
  /** When the last frame was acknowledged to the host, for the rate cap. */
  lastAckAt: number
  /** A catch-up of lagging watchers is scheduled. */
  catchingUp: boolean
}

/** How often a watcher that fell behind is checked again until it has the newest frame. */
const CATCH_UP_INTERVAL_MS = 250

const seesSession = (conn: ConnectionInfo, sessionId: string): boolean =>
  conn.scope.sessions === 'all' || conn.scope.sessions.includes(sessionId)

const streamKey = (sessionId: string, tabId: number): string => `${sessionId}\u0000${tabId}`

function randomWatchId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return `w${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function registerBrowserViewCapability(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  options: BrowserViewCapabilityOptions,
): BrowserViewController {
  const newWatchId = options.newWatchId ?? randomWatchId
  const minFrameIntervalMs = options.minFrameIntervalMs ?? 100
  const setTimer = options.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  const now = options.now ?? (() => Date.now())
  let supported = false
  let enabled: boolean | null = null
  /** Bumped by every write of the switch, so a read that started before it is not taken. */
  let enabledGeneration = 0
  /** Bumped by every manifest change, so a listTabs reply from before it is not taken. */
  let supportGeneration = 0
  let loading: Promise<void> | null = null
  let unsubscribe: (() => void) | null = null
  const tabsBySession = new Map<string, BrowserViewTab[]>()
  /** Bumped by every host tab-list event, so an older listTabs reply is not taken. */
  const tabsGeneration = new Map<string, number>()
  /** A watch that ended before its watcher subscribed; kept as long as its topic. */
  const endedWatches = new Map<string, { connectionId: string; reason: BrowserViewEndReason }>()
  const inFlightWatches = new Map<string, number>()
  const watches = new Map<string, Watch>()
  const streams = new Map<string, Stream>()
  const streamsById = new Map<number, Stream>()

  const live = (): boolean => supported && enabled === true

  function loadEnabled(): Promise<void> {
    if (enabled !== null) return Promise.resolve()
    const generation = enabledGeneration
    loading ??= options
      .readEnabled()
      .then(value => {
        if (generation !== enabledGeneration || enabled !== null) return
        enabled = value
        publishConfig()
      })
      .catch(() => {
        // An unreadable settings file reads as off; the next ask tries again.
      })
      .finally(() => {
        loading = null
      })
    return loading
  }

  async function hostRequest(
    action: string,
    payload: unknown,
    host: HostBridge | null = options.host(),
  ): Promise<unknown> {
    if (!host) throw wireError('host_unavailable', 'browserView: the runtime has no host connection')
    const reply = await host.request({ namespace: 'nexus', capability: 'browserView', action } as never, payload)
    if (!reply.ok) {
      const code = reply.error.code
      if (code === 'target_not_found') throw wireError('not_found', 'browserView: no such tab in this session')
      if (code === 'too_many_streams') throw wireError('host_unavailable', 'browserView: the host holds the most streams it may')
      throw wireError('host_unavailable', `browserView: the host refused (${code})`)
    }
    return reply.result
  }

  const config = (): BrowserViewConfig => ({ supported, enabled: enabled === true })

  function publishConfig(): void {
    if (broker.subscribersOf(BROWSER_VIEW_CONFIG_TOPIC).length === 0) return
    broker.publish(BROWSER_VIEW_CONFIG_TOPIC, config(), { type: BROWSER_VIEW_CONFIG_EVENT })
  }

  function tabsState(sessionId: string): BrowserViewTabsState {
    return { sessionId, tabs: live() ? (tabsBySession.get(sessionId) ?? []) : [] }
  }

  function publishTabs(sessionId: string): void {
    const id = browserViewTabsTopic(sessionId)
    if (broker.subscribersOf(id).length === 0) return
    broker.publish(id, tabsState(sessionId), { type: BROWSER_VIEW_TABS_EVENT })
  }

  function publishAllTabs(): void {
    for (const sessionId of tabsBySession.keys()) publishTabs(sessionId)
  }

  async function refreshTabs(sessionId: string): Promise<void> {
    if (!live()) return
    const generation = tabsGeneration.get(sessionId) ?? 0
    const switchGeneration = enabledGeneration
    const support = supportGeneration
    try {
      const result = await hostRequest('listTabs', { sessionId })
      if (!live() || enabledGeneration !== switchGeneration || supportGeneration !== support) return
      if ((tabsGeneration.get(sessionId) ?? 0) !== generation) return
      tabsBySession.set(sessionId, toBrowserViewTabs(isRecord(result) ? result.tabs : undefined))
    } catch {
      // Keep what the events said.
    }
  }

  function endWatch(watchId: string, reason: BrowserViewEndReason | null): void {
    const watch = watches.get(watchId)
    if (!watch) return
    watches.delete(watchId)
    announceEnd(watchId, reason, watch.connectionId)
    const stream = streams.get(streamKey(watch.sessionId, watch.tabId))
    if (!stream) return
    stream.watchers.delete(watchId)
    if (stream.watchers.size === 0 && stream.joining === 0) dropStream(stream, true)
  }

  /** Tells the watcher why its watch ended (when there is a reason), then forgets the topic. */
  function announceEnd(watchId: string, reason: BrowserViewEndReason | null, connectionId: string): void {
    const topic = browserViewFramesTopic(watchId)
    if (reason) {
      endedWatches.set(watchId, { connectionId, reason })
      if (broker.subscribersOf(topic).length > 0) {
        broker.publish(topic, { reason }, { type: BROWSER_VIEW_ENDED_EVENT })
      }
    }
    // Long enough for the ending to reach the device; the watch id is never reused.
    setTimer(() => {
      endedWatches.delete(watchId)
      broker.dropTopic(topic)
    }, 60_000)
  }

  function dropStream(stream: Stream, stopOnHost: boolean): void {
    streams.delete(stream.key)
    if (stream.streamId === null) return
    streamsById.delete(stream.streamId)
    if (stopOnHost) void hostRequest('stop', { streamId: stream.streamId }).catch(() => undefined)
  }

  function endAll(reason: BrowserViewEndReason, stopOnHost: boolean): void {
    for (const stream of [...streams.values()]) {
      for (const watchId of stream.watchers) {
        const watch = watches.get(watchId)
        watches.delete(watchId)
        if (watch) announceEnd(watchId, reason, watch.connectionId)
      }
      stream.watchers.clear()
      dropStream(stream, stopOnHost)
    }
    watches.clear()
  }

  function onFrame(payload: unknown): void {
    if (!isRecord(payload) || typeof payload.streamId !== 'number' || typeof payload.seq !== 'number') return
    const stream = streamsById.get(payload.streamId)
    if (!stream || typeof payload.data !== 'string') return
    const frame: BrowserViewFrame = {
      tabId: stream.tabId,
      seq: payload.seq,
      mime: 'image/jpeg',
      data: payload.data,
      width: typeof payload.width === 'number' ? payload.width : 0,
      height: typeof payload.height === 'number' ? payload.height : 0,
    }
    stream.lastFrame = frame
    for (const watchId of stream.watchers) {
      const topic = browserViewFramesTopic(watchId)
      if (broker.subscribersOf(topic).length > 0) broker.publish(topic, frame, { type: BROWSER_VIEW_FRAME_EVENT })
    }
    catchUpWatchers(stream)
    // The ack lets the host send its next frame: at most one per `minFrameIntervalMs`. A subscriber
    // that still cannot keep up skips frames and is brought up to date with the newest one.
    const streamId = payload.streamId
    const seq = payload.seq
    const ack = (): void => {
      if (streamsById.get(streamId) !== stream) return
      stream.lastAckAt = now()
      void hostRequest('ackFrame', { streamId, seq }).catch(() => undefined)
    }
    const wait = stream.lastAckAt + minFrameIntervalMs - now()
    if (wait > 0) setTimer(ack, wait)
    else ack()
  }

  /**
   * A page that stops changing sends no further frame, so a watcher that skipped the last one is
   * brought up to date here rather than by the next publish.
   */
  function catchUpWatchers(stream: Stream): void {
    if (stream.catchingUp || streams.get(stream.key) !== stream) return
    let behind = false
    for (const watchId of stream.watchers) {
      if (broker.catchUp(browserViewFramesTopic(watchId))) behind = true
    }
    if (!behind) return
    stream.catchingUp = true
    setTimer(() => {
      stream.catchingUp = false
      catchUpWatchers(stream)
    }, CATCH_UP_INTERVAL_MS)
  }

  function onEnded(payload: unknown): void {
    if (!isRecord(payload) || typeof payload.streamId !== 'number') return
    const stream = streamsById.get(payload.streamId)
    if (!stream) return
    const reason: BrowserViewEndReason = payload.reason === 'tab_closed' ? 'tab_closed' : 'detached'
    // The host already ended it: drop it first so ending its watches sends no stop.
    dropStream(stream, false)
    for (const watchId of [...stream.watchers]) endWatch(watchId, reason)
    stream.watchers.clear()
  }

  function onHostEvent(event: HostEvent): void {
    const { capability, action } = event.route
    if (capability === 'browserView' && action === 'onFrame') onFrame(event.payload)
    else if (capability === 'browserView' && action === 'onEnded') onEnded(event.payload)
    else if (capability === 'browser' && action === 'sessionTabListChanged') {
      const payload = event.payload
      if (!isRecord(payload) || typeof payload.sessionId !== 'string' || payload.sessionId.includes('/')) return
      tabsGeneration.set(payload.sessionId, (tabsGeneration.get(payload.sessionId) ?? 0) + 1)
      tabsBySession.set(payload.sessionId, toBrowserViewTabs(payload.tabs))
      publishTabs(payload.sessionId)
    }
  }

  function subscribe(): void {
    unsubscribe?.()
    unsubscribe = options.subscribeEvents?.(onHostEvent) ?? null
  }

  async function watch(
    conn: ConnectionInfo,
    payload: BrowserViewWatchPayload,
    signal: AbortSignal,
  ): Promise<BrowserViewWatchResult> {
    await loadEnabled()
    if (!supported) throw wireError('host_unavailable', 'browserView: this desktop cannot show its tabs')
    if (enabled !== true) throw wireError('conflict', 'browserView: the desktop has the view off', { reason: 'disabled' })
    const pending = inFlightWatches.get(conn.connectionId) ?? 0
    const held = [...watches.values()].filter(w => w.connectionId === conn.connectionId).length
    if (held + pending >= BROWSER_VIEW_MAX_WATCHES_PER_CONNECTION) {
      throw wireError('conflict', 'browserView: this connection watches as many tabs as it may', { reason: 'limit' })
    }
    inFlightWatches.set(conn.connectionId, pending + 1)
    try {
      const key = streamKey(payload.sessionId, payload.tabId)
      let stream = streams.get(key)
      if (!stream) {
        const origin = options.host()
        const created: Stream = {
          key,
          sessionId: payload.sessionId,
          tabId: payload.tabId,
          streamId: null,
          starting: null,
          joining: 0,
          watchers: new Set(),
          lastFrame: null,
          lastAckAt: 0,
          catchingUp: false,
        }
        created.starting = hostRequest('start', {
          sessionId: payload.sessionId,
          tabId: payload.tabId,
          ...(payload.maxWidth !== undefined ? { maxWidth: payload.maxWidth } : {}),
          ...(payload.maxHeight !== undefined ? { maxHeight: payload.maxHeight } : {}),
        }, origin).then(result => {
          const streamId = isRecord(result) && typeof result.streamId === 'number' ? result.streamId : null
          if (streamId === null) throw wireError('internal', 'browserView: the host answered no stream id')
          created.streamId = streamId
          created.starting = null
          if (streams.get(key) === created) streamsById.set(streamId, created)
          else void hostRequest('stop', { streamId }, origin).catch(() => undefined)
        })
        streams.set(key, created)
        stream = created
      }
      if (stream.starting) {
        stream.joining += 1
        try {
          await stream.starting
        } catch (error) {
          if (streams.get(key) === stream) streams.delete(key)
          throw error
        } finally {
          stream.joining -= 1
        }
      }
      if (!live()) {
        throw wireError('conflict', 'browserView: the desktop has the view off', { reason: 'disabled' })
      }
      if (streams.get(key) !== stream) {
        throw wireError('host_unavailable', 'browserView: the stream ended while it started')
      }
      if (signal.aborted) {
        // The connection went away while the host started the stream.
        if (stream.watchers.size === 0 && stream.joining === 0) dropStream(stream, true)
        throw wireError('cancelled', 'browserView: the watch was cancelled')
      }
      const watchId = newWatchId()
      watches.set(watchId, { watchId, connectionId: conn.connectionId, sessionId: payload.sessionId, tabId: payload.tabId })
      stream.watchers.add(watchId)
      return { watchId }
    } finally {
      const left = (inFlightWatches.get(conn.connectionId) ?? 1) - 1
      if (left > 0) inFlightWatches.set(conn.connectionId, left)
      else inFlightWatches.delete(conn.connectionId)
    }
  }

  broker.registerProvider({
    matches: (id: TopicId) => id === BROWSER_VIEW_CONFIG_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, BROWSER_VIEW_TOPIC_SCOPE),
    async *snapshot(): AsyncIterable<SnapshotPage> {
      await loadEnabled()
      yield { type: BROWSER_VIEW_CONFIG_EVENT, payload: config() }
    },
  } satisfies TopicProvider)

  broker.registerProvider({
    matches: (id: TopicId) => sessionOfBrowserViewTabsTopic(id) !== null,
    authorize: (id, conn) => {
      const sessionId = sessionOfBrowserViewTabsTopic(id)
      return sessionId !== null && scopeAllows(conn.scope.mode, BROWSER_VIEW_TOPIC_SCOPE) && seesSession(conn, sessionId)
    },
    async *snapshot(id: TopicId): AsyncIterable<SnapshotPage> {
      const sessionId = sessionOfBrowserViewTabsTopic(id)
      if (!sessionId) return
      await loadEnabled()
      await refreshTabs(sessionId)
      if (!tabsBySession.has(sessionId)) tabsBySession.set(sessionId, [])
      yield { type: BROWSER_VIEW_TABS_EVENT, payload: tabsState(sessionId) }
    },
  } satisfies TopicProvider)

  broker.registerProvider({
    matches: (id: TopicId) => watchOfBrowserViewFramesTopic(id) !== null,
    // Security: only the connection that started the watch reads its frames.
    authorize: (id, conn) => {
      const watchId = watchOfBrowserViewFramesTopic(id)
      if (!watchId) return false
      const watch = watches.get(watchId)
      if (watch) return watch.connectionId === conn.connectionId
      const ended = endedWatches.get(watchId)
      return ended !== undefined && ended.connectionId === conn.connectionId
    },
    async *snapshot(id: TopicId): AsyncIterable<SnapshotPage> {
      const watchId = watchOfBrowserViewFramesTopic(id)
      if (!watchId) return
      const ended = endedWatches.get(watchId)
      if (ended) {
        yield { type: BROWSER_VIEW_ENDED_EVENT, payload: { reason: ended.reason } }
        return
      }
      const watch = watches.get(watchId)
      const frame = watch ? streams.get(streamKey(watch.sessionId, watch.tabId))?.lastFrame : null
      if (frame) yield { type: BROWSER_VIEW_FRAME_EVENT, payload: frame }
    },
  } satisfies TopicProvider)

  registry.registerCapability({
    cap: BROWSER_VIEW_CAPABILITY,
    actions: {
      setEnabled: { scope: BROWSER_VIEW_ACTION_SCOPES.setEnabled, guard: isBrowserViewSetEnabledPayload },
      watch: {
        scope: BROWSER_VIEW_ACTION_SCOPES.watch,
        sessionOf: sessionOfBrowserViewWatchPayload,
        guard: isBrowserViewWatchPayload,
      },
      unwatch: { scope: BROWSER_VIEW_ACTION_SCOPES.unwatch, guard: isBrowserViewUnwatchPayload },
    },
    handle: async request => {
      switch (request.route.act) {
        case 'setEnabled': {
          const { enabled: next } = request.payload as BrowserViewSetEnabledPayload
          await options.writeEnabled(next)
          enabledGeneration += 1
          enabled = next
          if (!next) endAll('disabled', true)
          publishConfig()
          if (next) for (const sessionId of tabsBySession.keys()) await refreshTabs(sessionId)
          publishAllTabs()
          return config()
        }
        case 'watch':
          return watch(request.conn, request.payload as BrowserViewWatchPayload, request.signal)
        case 'unwatch': {
          const { watchId } = request.payload as BrowserViewUnwatchPayload
          const held = watches.get(watchId)
          if (!held || held.connectionId !== request.conn.connectionId) {
            throw wireError('not_found', 'browserView: no such watch on this connection')
          }
          endWatch(watchId, null)
          return { ok: true }
        }
        default:
          throw wireError('unknown_route', `browserView has no action '${request.route.act}'`)
      }
    },
  })

  return {
    setSupported(next: boolean): void {
      if (next === supported) return
      supported = next
      supportGeneration += 1
      if (next) {
        subscribe()
        void loadEnabled()
      } else {
        unsubscribe?.()
        unsubscribe = null
        endAll('host_gone', false)
      }
      publishConfig()
      publishAllTabs()
    },
    bridgeChanged(): void {
      if (!supported) return
      // The old bridge's adapter took its streams with it.
      endAll('host_gone', false)
      subscribe()
    },
    connectionClosed(connectionId: string): void {
      for (const watch of [...watches.values()]) {
        if (watch.connectionId === connectionId) endWatch(watch.watchId, null)
      }
    },
    dispose(): void {
      unsubscribe?.()
      unsubscribe = null
      endAll('host_gone', false)
    },
  }
}
