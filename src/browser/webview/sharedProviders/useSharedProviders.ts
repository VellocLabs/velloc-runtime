/**
 * Contract: a window's reading of the providers other people share with this
 * person (F-47). Null where this window has no part in sharing: off the beta
 * channel, on a remote client's page, and until the first state arrived.
 */
import { useContext, useSyncExternalStore } from 'react'

import { currentUiChannel } from '@/branding/updateChannels'

import {
  SHARED_PROVIDERS_CAPABILITY,
  SHARED_PROVIDERS_TOPIC,
  type SharedProvidersState,
  type SharedProviderView,
} from '../../modelShare/consumer/sharedProvidersState'
import { ModelSharingContext, type ModelSharingConnection } from '../modelSharing/useModelSharing'
import { NO_STORE, topicStores } from '../modelSharing/topicStore'

const isState = (value: unknown): value is SharedProvidersState =>
  typeof value === 'object' && value !== null && Array.isArray((value as { providers?: unknown }).providers)

const stores = topicStores(SHARED_PROVIDERS_TOPIC, conn => conn.can(SHARED_PROVIDERS_CAPABILITY, 'add'), isState)

/** One of them; an undefined id reads nothing and subscribes to nothing. */
export function useSharedProvider(id: string | undefined): SharedProviderView | null {
  const conn = useContext(ModelSharingContext)?.conn
  const store = conn && id !== undefined ? stores(conn) : NO_STORE
  const state = useSyncExternalStore(store.subscribe, store.get, () => null)
  return state?.providers.find(provider => provider.id === id) ?? null
}

/** The way to add one, or null where this window has no part in sharing. */
export function useSharedProvidersConnection(): ModelSharingConnection | null {
  const conn = useContext(ModelSharingContext)?.conn
  return conn && currentUiChannel() === 'beta' && conn.can(SHARED_PROVIDERS_CAPABILITY, 'add') ? conn : null
}

/** Longer than the runtime can take to reach the relay and the sharer twice, so that its own answer is the one shown. */
const ANSWER_TIMEOUT_MS = 120_000

export const askSharedProviders = <T,>(conn: ModelSharingConnection, action: string, payload: Record<string, string | boolean>): Promise<T> =>
  conn.request<T>(`${SHARED_PROVIDERS_CAPABILITY}.${action}`, payload, { timeoutMs: ANSWER_TIMEOUT_MS })
