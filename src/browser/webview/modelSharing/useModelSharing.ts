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
import type { InviteArrival } from '../sharedProviders/arrivingInvite'
import { NO_STORE, topicStores, type TopicStore } from './topicStore'

export type ModelSharingConnection = Pick<RuntimeConnection, 'subscribe' | 'request' | 'can' | 'watchLinkState' | 'state'>

/** `open` shows the sharing screen, closing whatever covers the conversation. */
export type ModelSharingSource = {
  conn: ModelSharingConnection
  shown: boolean
  open: () => void
  close: () => void
  /** The invite link that was opened on this computer, if any. */
  arrival?: InviteArrival
  /** The dialog that adds what another person shares: whether the person opened it, and how. */
  adding?: {
    open: boolean
    start: () => void
    end: () => void
    /** Closes whatever covers the conversation. */
    leavePage: () => void
  }
}

/** Null: this window has no part in sharing (a remote client's page). */
export const ModelSharingContext = createContext<ModelSharingSource | null>(null)

const isState = (value: unknown): value is ModelSharingState =>
  typeof value === 'object' && value !== null && 'phase' in value && 'sharing' in value

const stores = topicStores(MODEL_SHARING_TOPIC, conn => conn.can(MODEL_SHARING_CAPABILITY, 'setOn'), isState)
const storeOf = (conn: ModelSharingConnection | null | undefined): TopicStore<ModelSharingState> =>
  conn && currentUiChannel() === 'beta' ? stores(conn) : NO_STORE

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
 * still unanswered is dropped. `capability`: whose actions they are.
 */
export function useSharingAct(conn: ModelSharingConnection, inOrder = false, capability = MODEL_SHARING_CAPABILITY): SharingAct {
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
      const send = () => conn.request<{ ok?: boolean; reason?: string }>(`${capability}.${action}`, payload ?? {})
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
    [conn, inOrder, capability],
  )
  const clear = useCallback(() => setFailed(null), [])
  return { act, busy, failed, clear }
}
