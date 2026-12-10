/**
 * Each session's view as this client left it (F-43): the one store every per-session part goes
 * through — pane layout and side panels, conversation scroll, terminal tabs, focus and caret.
 *
 * Contract: an in-memory snapshot, read synchronously (a session switch reads nothing from
 * storage); a change is written to the localStorage cache in a microtask, merged per session with
 * what other windows wrote, and sent to the runtime as that session's `view` row. `pagehide` and a
 * hidden page flush at once. Up to `SESSION_VIEW_MAX` sessions are kept, the least recently used
 * dropped first, from the first prune on (`sessionViewPrune.ts`); a dropped or deleted session's
 * runtime row is deleted with it.
 */
import { useSyncExternalStore } from 'react'

import { noteUiStateWrite } from '../uiState/uiStateSink'
import type { UiStateValue } from '../../uiState/uiStateProtocol'
import {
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

/** Keys of the stores this one replaced; removed on the first read, their values are not carried. */
const RETIRED_STORAGE_KEYS = ['nexus:conversation:scroll', 'nexus.terminal.layout']

type Snapshot = ReadonlyMap<string, SessionView>

let views: Map<string, SessionView> | null = null
const listeners = new Set<() => void>()
/** Sessions changed or removed here since the last flush. */
const dirty = new Set<string>()
/** Sessions whose runtime row may exist: seeded from it, or sent to it. */
const runtimeIds = new Set<string>()
let flushQueued = false
let capOn = false
let clock: () => number = Date.now

function readStorage(): Map<string, SessionView> {
  try {
    const raw = globalThis.localStorage?.getItem(SESSION_VIEW_STORAGE_KEY)
    return sanitizeSessionViews(raw == null ? null : JSON.parse(raw))
  } catch {
    return new Map()
  }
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
): void {
  if (!sessionId) return
  const prev = snapshot().get(sessionId)
  if (JSON.stringify(prev?.[part]) === JSON.stringify(value)) return
  const next: SessionView = { ...(prev ?? {}), usedAt: clock() }
  if (value === undefined) delete next[part]
  else (next as SessionViewParts)[part] = value
  commit(sessionId, next)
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
 * Keep the `keep` most recently used views and drop the rest, here and in the runtime; from now on
 * every write keeps to the cap. Returns the dropped session ids.
 */
export function pruneSessionViews(keep = SESSION_VIEW_MAX): string[] {
  capOn = true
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
  const capped = capOn ? leastRecentlyUsed(stored, SESSION_VIEW_MAX) : []
  for (const sessionId of capped) stored.delete(sessionId)
  try {
    globalThis.localStorage?.setItem(SESSION_VIEW_STORAGE_KEY, JSON.stringify(Object.fromEntries(stored)))
  } catch {
    // Storage may be unavailable or full; the runtime's copy is still sent.
  }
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
 * Boot: the runtime's rows (session id → value) replace the cached views of their sessions; a view
 * only the cache holds is sent up.
 */
export function seedSessionViews(runtimeRows: ReadonlyMap<string, UiStateValue>): void {
  const next = new Map(snapshot())
  for (const [sessionId, value] of runtimeRows) {
    runtimeIds.add(sessionId)
    const view = sanitizeSessionView(value)
    if (view) next.set(sessionId, view)
  }
  for (const sessionId of next.keys()) if (!runtimeRows.has(sessionId)) dirty.add(sessionId)
  try {
    globalThis.localStorage?.setItem(SESSION_VIEW_STORAGE_KEY, JSON.stringify(Object.fromEntries(next)))
  } catch {
    // Storage may be unavailable; the snapshot still holds the seeded views.
  }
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
  listeners.clear()
  dirty.clear()
  runtimeIds.clear()
  flushQueued = false
  capOn = false
  clock = now
}
