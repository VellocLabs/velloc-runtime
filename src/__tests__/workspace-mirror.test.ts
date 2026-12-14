import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RuntimeConnection } from '../browser/runtimeClient/RuntimeConnection'
import {
  MIRROR_RETRY_DELAYS_MS,
  WorkspaceStore,
  resetWorkspaceStoreForTests,
} from '../browser/webview/workspaceStore'

// A page whose first workspace subscribe the runtime never answers keeps an
// empty index for the rest of its life (no recent folders in the folder chip
// or the folder dialog), so the mirror subscribes again while nothing arrives.

const SEEDED = {
  version: 1,
  projects: [],
  recentFolders: [{ path: 'C:\\p\\project', name: 'project', lastUsedAt: 1 }],
  lastFolderByType: {},
  searchHistory: [],
}

type Listener = (event: { payload: unknown }) => void

/** A connection with the wire's one-subscription-per-topic: only the first
 *  listener of a topic starts it, and a second subscribe while one is held
 *  sends nothing. `undefined` from `stateOf` = no snapshot. */
function fakeConnection(stateOf: (attempt: number) => unknown) {
  let attempts = 0
  const listeners = new Set<Listener>()
  const connection = {
    subscribe: (_topic: string, listener: Listener) => {
      if (listeners.size === 0) {
        attempts += 1
        const state = stateOf(attempts)
        if (state !== undefined) listener({ payload: state })
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  } as unknown as RuntimeConnection
  return { connection, attempts: () => attempts }
}

async function attach(connection: RuntimeConnection): Promise<WorkspaceStore> {
  const store = new WorkspaceStore(() => undefined, () => 0)
  resetWorkspaceStoreForTests(store)
  store.attach(async () => connection)
  await vi.advanceTimersByTimeAsync(0)
  return store
}

afterEach(() => {
  vi.useRealTimers()
  resetWorkspaceStoreForTests()
})

describe('workspace mirror', () => {
  it('subscribes again when the first snapshot never arrives, then mirrors it', async () => {
    vi.useFakeTimers()
    const { connection, attempts } = fakeConnection(attempt => (attempt === 2 ? SEEDED : undefined))
    const store = await attach(connection)
    expect(store.getState().recentFolders).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(MIRROR_RETRY_DELAYS_MS[0])

    expect(attempts()).toBe(2)
    expect(store.getState().recentFolders.map(folder => folder.path)).toEqual(['C:\\p\\project'])
  })

  it('keeps the first subscription once a snapshot arrived', async () => {
    vi.useFakeTimers()
    const { connection, attempts } = fakeConnection(() => SEEDED)
    const store = await attach(connection)

    await vi.advanceTimersByTimeAsync(100_000)

    expect(attempts()).toBe(1)
    expect(store.getState().recentFolders).toHaveLength(1)
  })

  it('stops after the last delay', async () => {
    vi.useFakeTimers()
    const { connection, attempts } = fakeConnection(() => undefined)
    await attach(connection)

    const total = MIRROR_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    await vi.advanceTimersByTimeAsync(total + 1)

    expect(attempts()).toBe(1 + MIRROR_RETRY_DELAYS_MS.length)
  })

  it('stops retrying once the page detaches', async () => {
    vi.useFakeTimers()
    const { connection, attempts } = fakeConnection(() => undefined)
    const store = await attach(connection)
    // The retry is armed, and detaching ends it rather than leaving it to fire later.
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    store.detach()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(100_000)

    expect(attempts()).toBe(1)
  })
})
