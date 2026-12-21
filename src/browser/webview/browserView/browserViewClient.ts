/**
 * A paired device's read of the desktop's browser tabs (F-24): the switch on `browserView/config`, a
 * session's tabs on `browserView/tabs/<sessionId>`, and one tab's pictures through `browserView.watch`.
 * The desktop's own window never uses this: it shows the native tab view.
 */
import * as React from 'react'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import {
  BROWSER_VIEW_CONFIG_TOPIC,
  BROWSER_VIEW_ENDED_EVENT,
  BROWSER_VIEW_FRAME_EVENT,
  browserViewFramesTopic,
  browserViewTabsTopic,
  toBrowserViewTabs,
  type BrowserViewConfig,
  type BrowserViewEndReason,
  type BrowserViewFrame,
  type BrowserViewTab,
} from '../../../browserView/browserViewProtocol'

export type BrowserViewConnection = Pick<RuntimeConnection, 'subscribe' | 'request'> &
  Partial<Pick<RuntimeConnection, 'watchLinkState'>>
type OpenConnection = () => Promise<BrowserViewConnection>

/** What a watched tab shows: nothing yet, a picture, or why there is none. */
export type BrowserTabPicture =
  | { kind: 'waiting' }
  | { kind: 'frame'; frame: BrowserViewFrame }
  | { kind: 'ended'; reason: BrowserViewEndReason }
  | { kind: 'failed'; reason: 'disabled' | 'not_found' | 'limit' | 'other' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function browserViewConfigOf(payload: unknown): BrowserViewConfig | null {
  if (!isRecord(payload)) return null
  return { supported: payload.supported === true, enabled: payload.enabled === true }
}

/** The published tabs of `sessionId`, or null for a payload of another shape. */
export function browserViewTabsOf(payload: unknown, sessionId: string): BrowserViewTab[] | null {
  if (!isRecord(payload) || payload.sessionId !== sessionId) return null
  return toBrowserViewTabs(payload.tabs)
}

export function browserViewFrameOf(payload: unknown): BrowserViewFrame | null {
  if (!isRecord(payload) || typeof payload.data !== 'string' || typeof payload.seq !== 'number') return null
  if (typeof payload.tabId !== 'number') return null
  return {
    tabId: payload.tabId,
    seq: payload.seq,
    mime: 'image/jpeg',
    data: payload.data,
    width: typeof payload.width === 'number' ? payload.width : 0,
    height: typeof payload.height === 'number' ? payload.height : 0,
  }
}

const END_REASONS: readonly BrowserViewEndReason[] = ['tab_closed', 'detached', 'disabled', 'host_gone']

export function browserViewEndOf(payload: unknown): BrowserViewEndReason {
  const reason = isRecord(payload) ? payload.reason : undefined
  return END_REASONS.includes(reason as BrowserViewEndReason) ? (reason as BrowserViewEndReason) : 'detached'
}

/** Why a watch request was refused, from the runtime's error. */
export function watchFailureOf(error: unknown): 'disabled' | 'not_found' | 'limit' | 'other' {
  if (!isRecord(error)) return 'other'
  const wire = isRecord(error.wire) ? error.wire : error
  if (wire.code === 'not_found') return 'not_found'
  const reason = isRecord(wire.data) ? wire.data.reason : undefined
  if (wire.code === 'conflict' && reason === 'disabled') return 'disabled'
  if (wire.code === 'conflict' && reason === 'limit') return 'limit'
  return 'other'
}

/**
 * How long a watch the host or the link ended waits before it asks again. Doubled by each refusal in
 * a row, up to the longest wait.
 */
const REWATCH_DELAY_MS = 2_000
const REWATCH_MAX_DELAY_MS = 30_000

/**
 * Watches one tab: asks for the watch, reads its frames, and on release stops reading and gives the
 * watch back. A watch the host or the link lost (`detached`, `host_gone`, the connection dropping
 * and coming back, a host that cannot answer yet) is asked for again; one the desktop or the tab
 * ended is not. `onPicture` hears
 * every change; nothing is heard after release.
 */
export function watchBrowserTab(
  connection: BrowserViewConnection,
  target: { sessionId: string; tabId: number; maxWidth?: number; maxHeight?: number },
  onPicture: (picture: BrowserTabPicture) => void,
  timers: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void } = {
    set: (run, ms) => setTimeout(run, ms),
    clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): () => void {
  let released = false
  let unsubscribe: (() => void) | null = null
  let watchId: string | null = null
  let attempt = 0
  let retry: unknown = null
  let refusals = 0

  const letGo = (): void => {
    unsubscribe?.()
    unsubscribe = null
    if (watchId !== null) {
      void connection.request('browserView.unwatch', { watchId }).catch(() => undefined)
      watchId = null
    }
  }

  const start = (): void => {
    const mine = ++attempt
    void connection
      .request<{ watchId: string }>('browserView.watch', target)
      .then(result => {
        if (released || mine !== attempt) {
          void connection.request('browserView.unwatch', { watchId: result.watchId }).catch(() => undefined)
          return
        }
        watchId = result.watchId
        refusals = 0
        unsubscribe = connection.subscribe<unknown>(browserViewFramesTopic(result.watchId), event => {
          if (released || mine !== attempt) return
          if (event.type === BROWSER_VIEW_ENDED_EVENT) {
            const reason = browserViewEndOf(event.payload)
            onPicture({ kind: 'ended', reason })
            unsubscribe?.()
            unsubscribe = null
            watchId = null
            if (reason === 'detached' || reason === 'host_gone') again()
            return
          }
          if (event.type !== BROWSER_VIEW_FRAME_EVENT) return
          const frame = browserViewFrameOf(event.payload)
          if (frame) onPicture({ kind: 'frame', frame })
        })
      })
      .catch(error => {
        if (released || mine !== attempt) return
        const reason = watchFailureOf(error)
        onPicture({ kind: 'failed', reason })
        if (reason !== 'other') return
        again()
        refusals += 1
      })
  }

  const again = (): void => {
    if (released || retry !== null) return
    retry = timers.set(() => {
      retry = null
      if (released) return
      letGo()
      start()
    }, Math.min(REWATCH_DELAY_MS * 2 ** refusals, REWATCH_MAX_DELAY_MS))
  }

  onPicture({ kind: 'waiting' })
  start()
  // A dropped link ends the watch on the runtime's side: ask again once it is back.
  let linkWasDown = false
  const unwatchLink = connection.watchLinkState?.(state => {
    if (state.status !== 'ready') {
      linkWasDown = true
      return
    }
    if (!linkWasDown) return
    linkWasDown = false
    watchId = null
    unsubscribe?.()
    unsubscribe = null
    again()
  })
  return () => {
    released = true
    if (retry !== null) timers.clear(retry)
    retry = null
    unwatchLink?.()
    letGo()
  }
}

/** Subscribes to `topic` on the page's connection while `on`; `listener` hears each payload. */
function useTopic(
  open: OpenConnection | undefined,
  topic: string | null,
  on: boolean,
  listener: (payload: unknown) => void,
): void {
  const listenerRef = React.useRef(listener)
  listenerRef.current = listener
  React.useEffect(() => {
    if (!open || !on || topic === null) return
    let live = true
    let unsubscribe: (() => void) | null = null
    void open()
      .then(connection => {
        if (!live) return
        unsubscribe = connection.subscribe<unknown>(topic as never, event => listenerRef.current(event.payload))
      })
      // A connection that may not read the topic shows nothing.
      .catch(() => undefined)
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [open, topic, on])
}

/** The desktop's switch, while this connection may watch; null until it is known or when it may not. */
export function useBrowserViewConfig(open: OpenConnection | undefined, allowed: boolean): BrowserViewConfig | null {
  const [config, setConfig] = React.useState<BrowserViewConfig | null>(null)
  useTopic(open, BROWSER_VIEW_CONFIG_TOPIC, allowed, payload => {
    const next = browserViewConfigOf(payload)
    if (next) setConfig(next)
  })
  React.useEffect(() => {
    if (!allowed) setConfig(null)
  }, [allowed])
  return config
}

/**
 * Feeds `onTabs` with `sessionId`'s tabs while `on`; an empty list when it turns off, so the pane that
 * follows the count closes.
 */
export function useBrowserViewTabs(
  open: OpenConnection | undefined,
  sessionId: string | null,
  on: boolean,
  onTabs: (sessionId: string, tabs: BrowserViewTab[]) => void,
): void {
  const topic = React.useMemo(() => {
    if (!sessionId) return null
    try {
      return browserViewTabsTopic(sessionId)
    } catch {
      return null
    }
  }, [sessionId])
  useTopic(open, topic, on, payload => {
    if (!sessionId) return
    const tabs = browserViewTabsOf(payload, sessionId)
    if (tabs) onTabs(sessionId, tabs)
  })
  const onTabsRef = React.useRef(onTabs)
  onTabsRef.current = onTabs
  React.useEffect(() => {
    if (!sessionId || !on) return
    return () => onTabsRef.current(sessionId, [])
  }, [sessionId, on])
}

/** One tab's picture while `target` names one; `waiting` otherwise. */
export function useBrowserTabPicture(
  open: OpenConnection | undefined,
  target: { sessionId: string; tabId: number; maxWidth?: number; maxHeight?: number } | null,
): BrowserTabPicture {
  const [picture, setPicture] = React.useState<BrowserTabPicture>({ kind: 'waiting' })
  const sessionId = target?.sessionId ?? null
  const tabId = target?.tabId ?? null
  const maxWidth = target?.maxWidth ?? null
  const maxHeight = target?.maxHeight ?? null
  React.useEffect(() => {
    setPicture({ kind: 'waiting' })
    if (!open || sessionId === null || tabId === null) return
    let live = true
    let release: (() => void) | null = null
    void open()
      .then(connection => {
        if (!live) return
        release = watchBrowserTab(
          connection,
          {
            sessionId,
            tabId,
            ...(maxWidth !== null ? { maxWidth } : {}),
            ...(maxHeight !== null ? { maxHeight } : {}),
          },
          next => {
            if (live) setPicture(next)
          },
        )
      })
      .catch(() => {
        if (live) setPicture({ kind: 'failed', reason: 'other' })
      })
    return () => {
      live = false
      release?.()
    }
  }, [open, sessionId, tabId, maxWidth, maxHeight])
  return picture
}

/**
 * The tab a device shows: the one it picked while that tab is still open, else the desktop's active
 * tab, else the first. Returns the list with `active` marking it, so the strip marks the shown tab
 * rather than the desktop's.
 */
export function withPictureTab<T extends { id: number; active: boolean }>(
  tabs: readonly T[],
  picked: number | undefined,
): readonly T[] {
  if (tabs.length === 0) return tabs
  const shown =
    (picked !== undefined && tabs.some(tab => tab.id === picked) ? picked : undefined) ??
    tabs.find(tab => tab.active)?.id ??
    tabs[0]!.id
  if (tabs.every(tab => tab.active === (tab.id === shown))) return tabs
  return tabs.map(tab => ({ ...tab, active: tab.id === shown }))
}
