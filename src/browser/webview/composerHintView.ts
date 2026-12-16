/**
 * The page's read of `hint/<sessionId>` (F-46): the one line a session offers
 * as the person's next message. One store per (connection, session), released
 * by the last listener, so every reader of a session shares one subscription.
 */
import * as React from 'react'

import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { hintStateOfPayload, hintTopic, type HintTopicState } from '../../composerHint/hintProtocol'

type Listener = (state: HintTopicState) => void

type Store = {
  state: HintTopicState | null
  listeners: Set<Listener>
  unsubscribe: (() => void) | null
}

const stores = new WeakMap<Pick<RuntimeConnection, 'subscribe'>, Map<string, Store>>()

function storeFor(connection: Pick<RuntimeConnection, 'subscribe'>, sessionId: string): Store {
  let bySession = stores.get(connection)
  if (!bySession) {
    bySession = new Map()
    stores.set(connection, bySession)
  }
  let store = bySession.get(sessionId)
  if (!store) {
    store = { state: null, listeners: new Set(), unsubscribe: null }
    bySession.set(sessionId, store)
  }
  return store
}

export function holdComposerHintView(
  connection: Pick<RuntimeConnection, 'subscribe'>,
  sessionId: string,
  listener: Listener,
): () => void {
  const store = storeFor(connection, sessionId)
  store.listeners.add(listener)
  if (store.unsubscribe === null) {
    store.unsubscribe = connection.subscribe<unknown>(hintTopic(sessionId), event => {
      const state = hintStateOfPayload(event.payload, sessionId)
      if (state === null) return
      store.state = state
      for (const each of Array.from(store.listeners)) each(state)
    })
  } else if (store.state !== null) {
    listener(store.state)
  }
  return () => {
    store.listeners.delete(listener)
    if (store.listeners.size === 0 && store.unsubscribe) {
      store.unsubscribe()
      store.unsubscribe = null
      store.state = null
    }
  }
}

/** One session's composer hint for its thread; null on a thread nobody can write in. */
export function useSessionComposerHint(
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined,
  sessionId: string | undefined,
  canWrite: boolean,
): string | null {
  const [held, setHeld] = React.useState<HintTopicState | null>(null)
  React.useEffect(() => {
    if (!runtimeConnection || !sessionId || !canWrite) {
      setHeld(null)
      return
    }
    let live = true
    let release: (() => void) | null = null
    void runtimeConnection().then(
      conn => {
        if (!live) return
        release = holdComposerHintView(conn, sessionId, state => {
          if (live) setHeld(state)
        })
      },
      () => {
        // No connection: no hint to read.
      },
    )
    return () => {
      live = false
      release?.()
    }
  }, [runtimeConnection, sessionId, canWrite])
  if (held === null || held.sessionId !== sessionId) return null
  return held.text
}
