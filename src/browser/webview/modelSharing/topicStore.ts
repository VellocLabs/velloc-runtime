/**
 * Contract: a window's reading of one topic of model sharing (F-47). One
 * subscription per connection, shared by every reader: the connection replays
 * its snapshot to a topic's first subscriber only. The grant is known once the
 * welcome has landed, so the subscription waits for it. Null off the beta
 * channel, and until the first state arrived.
 */
import { currentUiChannel } from '@/branding/updateChannels'
import type { RuntimeConnection } from '@/browser/runtimeClient/RuntimeConnection'

export type TopicStore<T> = { get(): T | null; subscribe(listener: () => void): () => void }
type Connection = Pick<RuntimeConnection, 'subscribe' | 'can' | 'watchLinkState'>

export const NO_STORE: TopicStore<never> = { get: () => null, subscribe: () => () => {} }

export function topicStores<T>(
  topic: string,
  granted: (conn: Connection) => boolean,
  isState: (value: unknown) => value is T,
): (conn: Connection) => TopicStore<T> {
  const stores = new WeakMap<Connection, TopicStore<T>>()
  const make = (conn: Connection): TopicStore<T> => {
    let state: T | null = null
    const listeners = new Set<() => void>()
    let unsubscribe: (() => void) | undefined
    let unwatch: (() => void) | undefined
    const attach = (): void => {
      if (unsubscribe || !granted(conn)) return
      unsubscribe = conn.subscribe(topic, event => {
        if (!isState(event.payload)) return
        state = event.payload
        for (const listener of [...listeners]) listener()
      })
    }
    return {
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
  }
  return conn => {
    if (currentUiChannel() !== 'beta') return NO_STORE
    let store = stores.get(conn)
    if (!store) {
      store = make(conn)
      stores.set(conn, store)
    }
    return store
  }
}
