// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSessionManager } from '../browser/webview/useSessionManager'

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
})
