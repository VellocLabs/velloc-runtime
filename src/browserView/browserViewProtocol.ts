/**
 * Security: pictures of a session's browser tabs on the runtime protocol (F-24), for a paired device
 * that has no native tab view. The desktop switches it on (`browserView.setEnabled`, `full`, the user
 * settings key `remoteBrowserView`); it is off until then. A `control` connection reads the switch on
 * `browserView/config`, a session's tabs on `browserView/tabs/<sessionId>` (only a session it may see),
 * and watches one tab with `browserView.watch`, whose frames arrive on `browserView/frames/<watchId>`,
 * readable by the connection that started the watch only. Nothing here sends input to a page or
 * changes what the desktop shows.
 */
import type { ScopeMode, TopicId } from '../browser/runtimeProtocol'

export const BROWSER_VIEW_CAPABILITY = 'browserView'

export const BROWSER_VIEW_CONFIG_TOPIC = 'browserView/config' as TopicId
const TABS_PREFIX = 'browserView/tabs/'
const FRAMES_PREFIX = 'browserView/frames/'

/** The `type` of each topic's snapshot and deltas. */
export const BROWSER_VIEW_CONFIG_EVENT = 'config'
export const BROWSER_VIEW_TABS_EVENT = 'tabs'
export const BROWSER_VIEW_FRAME_EVENT = 'frame'
export const BROWSER_VIEW_ENDED_EVENT = 'ended'

export const BROWSER_VIEW_TOPIC_SCOPE: ScopeMode = 'control'

export const BROWSER_VIEW_ACTION_SCOPES = {
  setEnabled: 'full',
  watch: 'control',
  unwatch: 'control',
} as const satisfies Record<string, ScopeMode>

/** Watches one connection may hold at once. */
export const BROWSER_VIEW_MAX_WATCHES_PER_CONNECTION = 2

/** Whether the host can stream (`supported`) and whether the desktop allows it (`enabled`). */
export type BrowserViewConfig = { supported: boolean; enabled: boolean }

export type BrowserViewTab = { id: number; title: string; url: string; active: boolean }

/** One session's tabs in the desktop's Nexus window; empty while the view is off. */
export type BrowserViewTabsState = { sessionId: string; tabs: BrowserViewTab[] }

export type BrowserViewFrame = {
  tabId: number
  seq: number
  mime: 'image/jpeg'
  /** Base64 of the JPEG bytes. */
  data: string
  /** The page's CSS viewport the frame shows; 0 when unknown. */
  width: number
  height: number
}

/**
 * Why a watch ended: the tab closed, the host's debug session ended, the desktop switched the view
 * off, or the runtime lost its host connection.
 */
export type BrowserViewEndReason = 'tab_closed' | 'detached' | 'disabled' | 'host_gone'

export type BrowserViewEnded = { reason: BrowserViewEndReason }

export type BrowserViewSetEnabledPayload = { enabled: boolean }
export type BrowserViewWatchPayload = { sessionId: string; tabId: number; maxWidth?: number; maxHeight?: number }
export type BrowserViewUnwatchPayload = { watchId: string }

export type BrowserViewWatchResult = { watchId: string }

export function browserViewTabsTopic(sessionId: string): TopicId {
  if (!isSessionId(sessionId)) {
    throw new RangeError(`[protocol] browserView tabs topic needs a session id without '/': ${JSON.stringify(sessionId)}`)
  }
  return `${TABS_PREFIX}${sessionId}` as TopicId
}

export function browserViewFramesTopic(watchId: string): TopicId {
  if (!isWatchId(watchId)) {
    throw new RangeError(`[protocol] browserView frames topic needs a watch id: ${JSON.stringify(watchId)}`)
  }
  return `${FRAMES_PREFIX}${watchId}` as TopicId
}

/** The session a tabs topic is about, or null for any other id. */
export function sessionOfBrowserViewTabsTopic(id: string): string | null {
  if (!id.startsWith(TABS_PREFIX)) return null
  const sessionId = id.slice(TABS_PREFIX.length)
  return isSessionId(sessionId) ? sessionId : null
}

/** The watch a frames topic is about, or null for any other id. */
export function watchOfBrowserViewFramesTopic(id: string): string | null {
  if (!id.startsWith(FRAMES_PREFIX)) return null
  const watchId = id.slice(FRAMES_PREFIX.length)
  return isWatchId(watchId) ? watchId : null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The frame a host or runtime frame payload carries for `tabId`, or null without its seq or data. */
export function toBrowserViewFrame(tabId: number, payload: Record<string, unknown>): BrowserViewFrame | null {
  if (typeof payload.data !== 'string' || typeof payload.seq !== 'number') return null
  return {
    tabId,
    seq: payload.seq,
    mime: 'image/jpeg',
    data: payload.data,
    width: typeof payload.width === 'number' ? payload.width : 0,
    height: typeof payload.height === 'number' ? payload.height : 0,
  }
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 300 && !value.includes('/')
}

function isWatchId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

const isTabId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0x7fffffff

const isEdge = (value: unknown): boolean =>
  value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 160 && value <= 1920)

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

export function isBrowserViewSetEnabledPayload(value: unknown): value is BrowserViewSetEnabledPayload {
  return isRecord(value) && hasOnly(value, ['enabled']) && typeof value.enabled === 'boolean'
}

export function isBrowserViewWatchPayload(value: unknown): value is BrowserViewWatchPayload {
  return (
    isRecord(value) &&
    hasOnly(value, ['sessionId', 'tabId', 'maxWidth', 'maxHeight']) &&
    isSessionId(value.sessionId) &&
    isTabId(value.tabId) &&
    isEdge(value.maxWidth) &&
    isEdge(value.maxHeight)
  )
}

export function isBrowserViewUnwatchPayload(value: unknown): value is BrowserViewUnwatchPayload {
  return isRecord(value) && hasOnly(value, ['watchId']) && isWatchId(value.watchId)
}

export function sessionOfBrowserViewWatchPayload(value: unknown): string | undefined {
  return isRecord(value) && isSessionId(value.sessionId) ? value.sessionId : undefined
}

/** A host tab row, or null when it is not one. */
export function toBrowserViewTab(value: unknown): BrowserViewTab | null {
  if (!isRecord(value) || !isTabId(value.id)) return null
  return {
    id: value.id,
    title: typeof value.title === 'string' ? value.title : '',
    url: typeof value.url === 'string' ? value.url : '',
    active: value.active === true,
  }
}

/** A host tab list, keeping only well-formed rows. */
export function toBrowserViewTabs(value: unknown): BrowserViewTab[] {
  if (!Array.isArray(value)) return []
  const tabs: BrowserViewTab[] = []
  for (const row of value) {
    const tab = toBrowserViewTab(row)
    if (tab) tabs.push(tab)
  }
  return tabs
}
