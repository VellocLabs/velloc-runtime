/**
 * The per-session pane records (F-9): each is the `layout` part of its session's view
 * (`sessionView/`), so a session switch reads nothing from storage, another window's write arrives
 * through that store, and a deleted session's record goes with its view. The per-kind pane weights
 * stay in the layout blob, refreshed by the `storage` event.
 */
import { useSyncExternalStore } from 'react'

import { LAYOUT_STORAGE_KEY, loadLayoutStorage, updateLayoutStorage } from './layoutStorage'
import {
  defaultSessionPaneRecord,
  sessionPaneRecordEquals,
  type PaneWeightByKind,
  type SessionPaneRecord,
  type SidePaneKind,
} from './paneLayout'
import {
  getSessionViews,
  removeSessionViews,
  subscribeSessionViews,
  touchSessionView,
  updateSessionView,
} from '../sessionView/sessionViewStore'
import type { SessionView } from '../sessionView/sessionViewRecord'

export interface SessionLayoutsSnapshot {
  records: ReadonlyMap<string, SessionPaneRecord>
  weights: PaneWeightByKind
}

export interface SessionLayoutsStore {
  getSnapshot(): SessionLayoutsSnapshot
  subscribe(listener: () => void): () => void
  /** The session's record, or the default when it has none (nothing is written). */
  get(sessionId: string): SessionPaneRecord
  /** Replace the session's record; `usedAt` is stamped now. Same record → nothing. */
  put(sessionId: string, record: SessionPaneRecord): void
  /** Stamp the session as just shown. */
  touch(sessionId: string): void
  /** Forget deleted sessions: their whole view. */
  remove(sessionIds: Iterable<string>): void
  setWeight(kind: SidePaneKind, weight: number): void
  /** Stop following the storage; for tests and teardown. */
  dispose(): void
}

function recordsOf(views: ReadonlyMap<string, SessionView>): Map<string, SessionPaneRecord> {
  const records = new Map<string, SessionPaneRecord>()
  for (const [sessionId, view] of views) if (view.layout) records.set(sessionId, view.layout)
  return records
}

export function createSessionLayoutsStore(now: () => number = Date.now): SessionLayoutsStore {
  let views = getSessionViews()
  let snapshot: SessionLayoutsSnapshot = { records: recordsOf(views), weights: loadLayoutStorage().paneWeightByKind }
  const listeners = new Set<() => void>()

  const publish = (next: SessionLayoutsSnapshot): void => {
    snapshot = next
    for (const listener of [...listeners]) listener()
  }

  const unsubscribeViews = subscribeSessionViews(() => {
    const next = getSessionViews()
    if (next === views) return
    views = next
    const records = recordsOf(next)
    const same =
      records.size === snapshot.records.size &&
      [...records].every(([id, record]) => {
        const prev = snapshot.records.get(id)
        return prev !== undefined && sessionPaneRecordEquals(prev, record)
      })
    if (!same) publish({ ...snapshot, records })
  })

  // Another window's write of the weights.
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== LAYOUT_STORAGE_KEY) return
    publish({ ...snapshot, weights: loadLayoutStorage().paneWeightByKind })
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage)
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    get: sessionId => snapshot.records.get(sessionId) ?? defaultSessionPaneRecord(),
    put: (sessionId, record) => {
      const prev = snapshot.records.get(sessionId)
      const stamped = { ...record, usedAt: now() }
      if (prev && sessionPaneRecordEquals({ ...prev, usedAt: stamped.usedAt }, stamped)) return
      updateSessionView(sessionId, 'layout', stamped)
    },
    touch: sessionId => {
      touchSessionView(sessionId)
    },
    remove: sessionIds => {
      removeSessionViews(sessionIds)
    },
    setWeight: (kind, weight) => {
      if (!Number.isFinite(weight) || weight <= 0) return
      const rounded = Math.round(weight * 10_000) / 10_000
      if (snapshot.weights[kind] === rounded) return
      const stored = updateLayoutStorage(prev =>
        prev.paneWeightByKind[kind] === rounded
          ? prev
          : { ...prev, paneWeightByKind: { ...prev.paneWeightByKind, [kind]: rounded } },
      )
      publish({ ...snapshot, weights: stored.paneWeightByKind })
    },
    dispose: () => {
      unsubscribeViews()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', onStorage)
      }
      listeners.clear()
    },
  }
}

/** The store's current snapshot, re-rendering on every commit. */
export function useSessionLayouts(store: SessionLayoutsStore): SessionLayoutsSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
