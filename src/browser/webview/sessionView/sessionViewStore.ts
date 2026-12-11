/**
 * Contract: each session's view as this client left it (F-43) — pane layout and side panels,
 * conversation scroll, terminal tabs, focus and caret, and every registered part — in one store. Reads are synchronous from
 * memory; a change is written to the localStorage cache in a microtask, merged per session with
 * what other windows wrote, and sent to the runtime as that session's `view` row; `pagehide` and a
 * hidden page flush at once. Each write keeps the `SESSION_VIEW_MAX` most recently used sessions;
 * a dropped or deleted session's runtime row is deleted with it.
 */
import { useSyncExternalStore } from 'react'

import { noteUiStateWrite } from '../uiState/uiStateSink'
import type { UiStateValue } from '../../uiState/uiStateProtocol'
import {
  hasViewParts,
  leastRecentlyUsed,
  sanitizeSessionView,
  sanitizeSessionViews,
  type SessionView,
  type SessionViewPart,
  type SessionViewParts,
} from './sessionViewRecord'

export const SESSION_VIEW_STORAGE_KEY = 'nexus:sessionView'
/** The runtime row key of a session's view (scope = session id). */
export const SESSION_VIEW_UI_STATE_KEY = 'view'
/** Sessions whose view is kept. */
export const SESSION_VIEW_MAX = 50

/** Retired keys: removed on the first read, their values not carried. */
const RETIRED_STORAGE_KEYS = ['nexus:conversation:scroll', 'nexus.terminal.layout']

type Snapshot = ReadonlyMap<string, SessionView>

let views: Map<string, SessionView> | null = null
const listeners = new Set<() => void>()
/** Sessions changed or removed here since the last flush. */
const dirty = new Set<string>()
/** Sessions whose runtime row may exist: seeded from it, or sent to it. */
const runtimeIds = new Set<string>()
/** The cache's text as last read or written here, and its views: parsed again only when it differs. */
let storedCopy: { raw: string | null; views: Map<string, SessionView> } | null = null
let flushQueued = false
let clock: () => number = Date.now

function readStorage(): Map<string, SessionView> {
  let raw: string | null = null
  try {
    raw = globalThis.localStorage?.getItem(SESSION_VIEW_STORAGE_KEY) ?? null
  } catch {
    return new Map()
  }
  if (!storedCopy || storedCopy.raw !== raw) {
    let parsed: unknown = null
    try {
      parsed = raw == null ? null : JSON.parse(raw)
    } catch {
      parsed = null
    }
    storedCopy = { raw, views: sanitizeSessionViews(parsed) }
  }
  return new Map(storedCopy.views)
}

function writeStorage(next: Map<string, SessionView>): void {
  const raw = JSON.stringify(Object.fromEntries(next))
  try {
    globalThis.localStorage?.setItem(SESSION_VIEW_STORAGE_KEY, raw)
  } catch {
    // Storage may be unavailable or full; memory and the runtime's copy still hold the views.
    return
  }
  storedCopy = { raw, views: new Map(next) }
}

function retireOldKeys(): void {
  try {
    for (const key of RETIRED_STORAGE_KEYS) globalThis.localStorage?.removeItem(key)
  } catch {
    // Storage may be unavailable.
  }
}

function snapshot(): Map<string, SessionView> {
  if (views === null) {
    retireOldKeys()
    views = readStorage()
  }
  return views
}

function publish(next: Map<string, SessionView>): void {
  views = next
  for (const listener of [...listeners]) listener()
}

function queueFlush(): void {
  if (flushQueued) return
  flushQueued = true
  queueMicrotask(flushSessionViews)
}

function commit(sessionId: string, view: SessionView | undefined): void {
  const next = new Map(snapshot())
  if (view) next.set(sessionId, view)
  else next.delete(sessionId)
  dirty.add(sessionId)
  publish(next)
  queueFlush()
}

/** Every kept session's view. */
export function getSessionViews(): Snapshot {
  return snapshot()
}

export function getSessionView(sessionId: string): SessionView | undefined {
  return snapshot().get(sessionId)
}

export function subscribeSessionViews(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The views, re-rendering on every change. */
export function useSessionViews(): Snapshot {
  return useSyncExternalStore(subscribeSessionViews, getSessionViews, getSessionViews)
}

/**
 * Set one part of a session's view (`undefined` clears it) and mark the session just used. The
 * same value as stored writes nothing.
 */
export function updateSessionView<P extends SessionViewPart>(
  sessionId: string,
  part: P,
  value: SessionViewParts[P] | undefined,
): void
export function updateSessionView(sessionId: string, part: string, value: unknown): void
export function updateSessionView(sessionId: string, part: string, value: unknown): void {
  if (!sessionId || part === 'usedAt') return
  const prev = snapshot().get(sessionId)
  if (JSON.stringify(prev?.[part]) === JSON.stringify(value)) return
  const next: SessionView = { ...(prev ?? {}), usedAt: clock() }
  if (value === undefined) delete next[part]
  else next[part] = value
  commit(sessionId, hasViewParts(next) ? next : undefined)
}

/** Mark a session as just shown; a session with no view stays without one. */
export function touchSessionView(sessionId: string): void {
  const prev = snapshot().get(sessionId)
  if (!prev) return
  commit(sessionId, { ...prev, usedAt: clock() })
}

/** Forget these sessions' views, here and in the runtime. */
export function removeSessionViews(sessionIds: Iterable<string>): void {
  for (const sessionId of sessionIds) {
    if (snapshot().has(sessionId) || runtimeIds.has(sessionId)) commit(sessionId, undefined)
  }
}

/**
 * Keep the `keep` most recently used views and drop the rest, here and in the runtime, with any
 * runtime row the cache no longer holds. Returns the dropped session ids.
 */
export function pruneSessionViews(keep = SESSION_VIEW_MAX): string[] {
  const current = snapshot()
  const dropped = leastRecentlyUsed(current, keep)
  // A runtime row whose session is no longer kept here (dropped by another window) goes too.
  for (const sessionId of runtimeIds) if (!current.has(sessionId)) dropped.push(sessionId)
  if (dropped.length === 0) return []
  const next = new Map(current)
  for (const sessionId of dropped) {
    next.delete(sessionId)
    dirty.add(sessionId)
  }
  publish(next)
  flushSessionViews()
  return dropped
}

/** Write what changed now: localStorage merged per session, then the runtime rows. */
export function flushSessionViews(): void {
  flushQueued = false
  if (dirty.size === 0) return
  const mine = snapshot()
  const stored = readStorage()
  const changed = [...dirty]
  dirty.clear()
  for (const sessionId of changed) {
    const view = mine.get(sessionId)
    if (view) stored.set(sessionId, view)
    else stored.delete(sessionId)
  }
  const capped = leastRecentlyUsed(stored, SESSION_VIEW_MAX)
  for (const sessionId of capped) stored.delete(sessionId)
  writeStorage(stored)
  for (const sessionId of new Set([...changed, ...capped])) {
    const view = stored.get(sessionId)
    if (view) {
      runtimeIds.add(sessionId)
      noteUiStateWrite({ scope: sessionId, key: SESSION_VIEW_UI_STATE_KEY, value: view })
    } else if (runtimeIds.delete(sessionId) || changed.includes(sessionId)) {
      noteUiStateWrite({ scope: sessionId, key: SESSION_VIEW_UI_STATE_KEY, value: null })
    }
  }
  publish(stored)
}

/**
 * Boot: per session, the more recently used of the runtime's row (session id → value) and the
 * cached view wins; a cached view that wins, or that the runtime lacks, is sent up. A change this
 * page made before the load always wins.
 */
export function seedSessionViews(runtimeRows: ReadonlyMap<string, UiStateValue>): void {
  const mine = snapshot()
  const next = new Map(mine)
  for (const [sessionId, value] of runtimeRows) {
    runtimeIds.add(sessionId)
    if (dirty.has(sessionId)) continue
    const view = sanitizeSessionView(value)
    const cached = mine.get(sessionId)
    if (view && (!cached || view.usedAt >= cached.usedAt)) next.set(sessionId, view)
    else if (cached) dirty.add(sessionId)
  }
  for (const sessionId of next.keys()) if (!runtimeRows.has(sessionId)) dirty.add(sessionId)
  writeStorage(next)
  publish(next)
  if (dirty.size > 0) queueFlush()
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== SESSION_VIEW_STORAGE_KEY) return
  // Another window's write: take it, keeping this window's changes not yet flushed.
  const next = readStorage()
  const mine = snapshot()
  for (const sessionId of dirty) {
    const view = mine.get(sessionId)
    if (view) next.set(sessionId, view)
    else next.delete(sessionId)
  }
  publish(next)
}

function onHidden(): void {
  if (document.visibilityState === 'hidden') flushSessionViews()
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', onStorage)
  window.addEventListener('pagehide', flushSessionViews)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHidden)
}

/** Test seam: forget everything, as in a fresh page, with an optional clock. */
export function resetSessionViewsForTests(now: () => number = Date.now): void {
  views = null
  storedCopy = null
  listeners.clear()
  dirty.clear()
  runtimeIds.clear()
  flushQueued = false
  clock = now
}
