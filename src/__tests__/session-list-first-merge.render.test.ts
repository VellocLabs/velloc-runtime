// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { noteSessionListRead, useIsFirstSession } from '../browser/webview/firstSessions'
import { useSessionManager } from '../browser/webview/useSessionManager'
import { WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'

// The boot overlay waits for the session list, so the first list from the
// runtime is shown when it arrives; later changes are gathered for 16 ms.

const BOOT = 'boot-session'

describe('the first session list', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is shown without waiting for a timer', () => {
    const { result } = renderHook(() => useSessionManager({ openingSessionId: BOOT }))
    expect(result.current.sessions).toHaveLength(0)
    act(() => {
      result.current.applyRemoteList([{ sessionId: BOOT, title: 'Open', messageCount: 2, updatedAt: 1_000 }])
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(result.current.sessions.map(entry => entry.sessionId)).toEqual([BOOT])
  })

  it('drops a merge that was waiting, so nothing older is applied after it', () => {
    const { result } = renderHook(() => useSessionManager({ openingSessionId: BOOT }))
    act(() => {
      result.current.applyRemoteUpdate({ sessionId: 'early', title: 'Early', messageCount: 1, updatedAt: 500 })
    })
    expect(result.current.sessions).toHaveLength(0)
    act(() => {
      result.current.applyRemoteList([{ sessionId: BOOT, title: 'Open', messageCount: 2, updatedAt: 1_000 }])
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(result.current.sessions.map(entry => entry.sessionId)).toEqual([BOOT])
  })

  it('gathers the lists that follow for 16 ms', () => {
    const { result } = renderHook(() => useSessionManager({ openingSessionId: BOOT }))
    act(() => {
      result.current.applyRemoteList([{ sessionId: BOOT, title: 'Open', messageCount: 2, updatedAt: 1_000 }])
    })
    act(() => {
      result.current.applyRemoteList([
        { sessionId: BOOT, title: 'Open', messageCount: 2, updatedAt: 1_000 },
        { sessionId: 'second', title: 'Second', messageCount: 1, updatedAt: 2_000 },
      ])
    })
    expect(result.current.sessions).toHaveLength(1)
    act(() => {
      vi.advanceTimersByTime(16)
    })
    expect(result.current.sessions.map(entry => entry.sessionId).sort()).toEqual([BOOT, 'second'].sort())
  })

  it('that lacks stored sessions never makes somebody with old ones new, whenever the rest comes', () => {
    const store = new WorkspaceStore(() => undefined)
    ;(store as unknown as { replace: (state: unknown) => void }).replace({})
    resetWorkspaceStoreForTests(store)
    const seen: Array<boolean | null> = []
    const empty = { sessionId: 'new', templateType: 'chat', messageCount: 0, updatedAt: 2_000 }
    const old = { sessionId: 'old', templateType: 'chat', messageCount: 4, updatedAt: 1_000 }
    const { result } = renderHook(() => {
      const manager = useSessionManager({ openingSessionId: BOOT })
      seen.push(useIsFirstSession('new', manager.sessions))
      return manager
    })
    const list = (rows: Array<typeof empty>, isComplete?: boolean) => {
      act(() => result.current.applyRemoteList(rows, isComplete))
      act(() => { vi.advanceTimersByTime(16) })
    }
    list([empty])
    expect(seen.at(-1)).toBeNull()
    list([empty, old], true)
    expect(seen.at(-1)).toBe(false)
    expect(seen).not.toContain(true)
    // The runtime started again: its first list has the live sessions only.
    list([empty])
    expect(seen.at(-1)).toBeNull()
    expect(seen).not.toContain(true)
    list([empty], false)
    expect(seen.at(-1)).toBe(false)
    noteSessionListRead(undefined)
    resetWorkspaceStoreForTests(null)
  })
})
