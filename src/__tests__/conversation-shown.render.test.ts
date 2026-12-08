// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  loadingSkeletonState,
  registerLoadingSkeleton,
  type LoadingSkeletonReporter,
} from '../browser/webview/loadingSkeletonPresence'
import { useConversationShown } from '../browser/webview/useConversationShown'

type Session = { status: string; snapshot: { messageCount: number } | null }

const LOADING: Session = { status: 'initializing', snapshot: null }
const READY: Session = { status: 'ready', snapshot: { messageCount: 4 } }
const MID_TURN: Session = { status: 'submitting', snapshot: { messageCount: 4 } }

describe('useConversationShown', () => {
  const live: LoadingSkeletonReporter[] = []
  const thread = (sessionId: string): LoadingSkeletonReporter => {
    const reporter = registerLoadingSkeleton(sessionId)
    live.push(reporter)
    return reporter
  }
  afterEach(() => {
    for (const reporter of live.splice(0)) reporter.release()
  })

  it('is true when the snapshot and the transcript arrive together and no skeleton ever shows', () => {
    // A page opened on a session whose runtime is already running: the first attached state
    // carries the whole conversation, so the thread reports "no skeleton" in that commit.
    const { result, rerender } = renderHook(
      ({ session }: { session: Session }) => useConversationShown(session, 's1'),
      { initialProps: { session: LOADING } },
    )
    expect(result.current).toBe(false)
    const t = thread('s1')
    act(() => t.report(false))
    rerender({ session: READY })
    expect(result.current).toBe(true)
  })

  it('is true when the skeleton went away before the session was attached', () => {
    const { result, rerender } = renderHook(
      ({ session }: { session: Session }) => useConversationShown(session, 's1'),
      { initialProps: { session: LOADING } },
    )
    const t = thread('s1')
    act(() => t.report(true))
    act(() => t.report(false))
    expect(result.current).toBe(false)
    rerender({ session: READY })
    expect(result.current).toBe(true)
  })

  it('is true for a session with a turn in flight', () => {
    const { result } = renderHook(() => useConversationShown(MID_TURN, 's1'))
    const t = thread('s1')
    act(() => t.report(false))
    expect(result.current).toBe(true)
  })

  it('waits while the skeleton covers an attached session, then turns true when it goes', () => {
    const { result } = renderHook(() => useConversationShown(READY, 's1'))
    const t = thread('s1')
    act(() => t.report(true))
    expect(result.current).toBe(false)
    act(() => t.report(false))
    expect(result.current).toBe(true)
  })

  it('waits for a thread that has not reported', () => {
    const { result } = renderHook(() => useConversationShown(READY, 's1'))
    thread('s1')
    expect(loadingSkeletonState('s1')).toBeUndefined()
    expect(result.current).toBe(false)
  })

  it('ignores another session and an empty conversation', () => {
    const other = thread('s2')
    act(() => other.report(false))
    const first = renderHook(() => useConversationShown(READY, 's1'))
    expect(first.result.current).toBe(false)
    const t = thread('s1')
    act(() => t.report(false))
    const empty = renderHook(() =>
      useConversationShown({ status: 'ready', snapshot: { messageCount: 0 } }, 's1'),
    )
    expect(empty.result.current).toBe(false)
  })

  it('stays true after the skeleton returns or the thread goes', () => {
    const { result } = renderHook(() => useConversationShown(READY, 's1'))
    const t = thread('s1')
    act(() => t.report(false))
    expect(result.current).toBe(true)
    act(() => t.report(true))
    expect(result.current).toBe(true)
    act(() => t.release())
    expect(result.current).toBe(true)
  })

  it('keeps one thread of a session when another thread of it goes', () => {
    // The shown side chat can also be the active session: two threads, one session.
    const { result } = renderHook(() => useConversationShown(READY, 's1'))
    const slot = thread('s1')
    const pane = thread('s1')
    act(() => pane.report(true))
    act(() => slot.report(false))
    expect(loadingSkeletonState('s1')).toBe(true)
    expect(result.current).toBe(false)
    act(() => pane.release())
    expect(loadingSkeletonState('s1')).toBe(false)
    expect(result.current).toBe(true)
  })
})
