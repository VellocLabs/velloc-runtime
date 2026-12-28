/**
 * Contract: a window's reading of `modelSharing/state` and its way to act on
 * it (F-47). Small and free of the sharing screen, so the top bar and Settings
 * can say how sharing stands without loading that chunk. Null everywhere but
 * on the beta channel, on this person's own desktop.
 */
import { createContext, useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'
import type { RuntimeConnection } from '@/browser/runtimeClient/RuntimeConnection'

import { MODEL_SHARING_CAPABILITY, MODEL_SHARING_TOPIC, type ModelSharingState } from '../../modelShare/modelSharingState'

export type ModelSharingConnection = Pick<RuntimeConnection, 'subscribe' | 'request' | 'can' | 'watchLinkState' | 'state'>

/** `open` shows the sharing screen, closing whatever covers the conversation. */
export type ModelSharingSource = { conn: ModelSharingConnection; shown: boolean; open: () => void; close: () => void }

/** Null: this window has no part in sharing (a remote client's page). */
export const ModelSharingContext = createContext<ModelSharingSource | null>(null)

type Store = { get(): ModelSharingState | null; subscribe(listener: () => void): () => void }

const stores = new WeakMap<ModelSharingConnection, Store>()
const noStore: Store = { get: () => null, subscribe: () => () => {} }

const isState = (value: unknown): value is ModelSharingState =>
  typeof value === 'object' && value !== null && 'phase' in value && 'sharing' in value

/**
 * One subscription per connection, shared by every reader: the connection
 * replays its snapshot to a topic's first subscriber only. The grant is known
 * once the welcome has landed, so the subscription waits for it.
 */
function storeFor(conn: ModelSharingConnection): Store {
  const existing = stores.get(conn)
  if (existing) return existing
  let state: ModelSharingState | null = null
  const listeners = new Set<() => void>()
  let unsubscribe: (() => void) | undefined
  let unwatch: (() => void) | undefined
  const attach = (): void => {
    if (unsubscribe || !conn.can(MODEL_SHARING_CAPABILITY, 'setOn')) return
    unsubscribe = conn.subscribe(MODEL_SHARING_TOPIC, event => {
      if (!isState(event.payload)) return
      state = event.payload
      for (const listener of [...listeners]) listener()
    })
  }
  const store: Store = {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        attach()
        unwatch = conn.watchLinkState(attach)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        unwatch?.()
        unsubscribe?.()
        unwatch = unsubscribe = undefined
        state = null
      }
    },
  }
  stores.set(conn, store)
  return store
}

const storeOf = (conn: ModelSharingConnection | null | undefined): Store =>
  conn && currentUiChannel() === 'beta' ? storeFor(conn) : noStore

export function useModelSharing(conn: ModelSharingConnection | null | undefined): ModelSharingState | null {
  const store = storeOf(conn)
  return useSyncExternalStore(store.subscribe, store.get, () => null)
}

/** What `pick` makes of the state; the reader renders again only when its JSON differs. */
export function useModelSharingPart<T>(
  conn: ModelSharingConnection | null | undefined,
  pick: (state: ModelSharingState | null) => T,
): T {
  const store = storeOf(conn)
  const part = useSyncExternalStore(store.subscribe, () => JSON.stringify(pick(store.get())), () => JSON.stringify(pick(null)))
  return useMemo(() => JSON.parse(part) as T, [part])
}

/** Whether requests reach the runtime now. */
export function useSharingLinkUp(conn: ModelSharingConnection): boolean {
  const watch = useCallback((listener: () => void) => conn.watchLinkState(listener), [conn])
  return useSyncExternalStore(watch, () => conn.state.status === 'ready', () => true)
}

export type SharingAct = {
  /** The answer, or null when it was refused or could not be done: `failed` says why then. */
  act: <T extends object = object>(action: string, payload?: unknown) => Promise<T | null>
  busy: boolean
  /** The runtime's reason, or `unreachable`; null while nothing went wrong. */
  failed: string | null
  clear: () => void
}

/**
 * One control's requests: a press while one runs is dropped, so a slow answer
 * is not asked for twice. With `inOrder` it serves several controls: each
 * request waits for the one before it, and only a repeat of the newest one
 * still unanswered is dropped.
 */
export function useSharingAct(conn: ModelSharingConnection, inOrder = false): SharingAct {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const pending = useRef<string[]>([])
  const last = useRef<Promise<unknown>>(Promise.resolve())
  const act = useCallback<SharingAct['act']>(
    async (action, payload) => {
      const asked = inOrder ? JSON.stringify([action, payload]) : ''
      if (pending.current.at(-1) === asked) return null
      pending.current.push(asked)
      setBusy(true)
      setFailed(null)
      const send = () => conn.request<{ ok?: boolean; reason?: string }>(`${MODEL_SHARING_CAPABILITY}.${action}`, payload ?? {})
      const answered = inOrder ? last.current.then(send, send) : send()
      last.current = answered
      try {
        const answer = await answered
        if (answer.ok !== false) return answer as never
        setFailed(answer.reason ?? 'refused')
        return null
      } catch {
        setFailed('unreachable')
        return null
      } finally {
        // Answers come in the order asked.
        pending.current.shift()
        setBusy(pending.current.length > 0)
      }
    },
    [conn, inOrder],
  )
  const clear = useCallback(() => setFailed(null), [])
  return { act, busy, failed, clear }
}
