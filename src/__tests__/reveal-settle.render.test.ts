// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import type { BrowserRuntimeClientState } from '../browser/webview/BrowserRuntimeClient'
import type { LocalSessionEntry } from '../browser/webview/useSessionManager'
import {
  REVEAL_SETTLE_CAP_MS,
  modelNamed,
  revealSettled,
  sessionListed,
} from '../browser/webview/revealSettle'
import { LAYOUT_QUIET_MS, useConversationLayoutQuiet } from '../browser/webview/conversationLayoutQuiet'
import { useConversationShown } from '../browser/webview/useConversationShown'
import { registerLoadingSkeleton } from '../browser/webview/loadingSkeletonPresence'
import { SESSION_WAIT_LIMIT_MS, useGuestReadySignal, type GuestReadySignalInput } from '../browser/webview/useGuestReadySignal'
import { afterFrameDrawn, FRAME_DRAWN_CAP_MS } from '../browser/webview/afterFrameDrawn'

const catalog = (enabled = true): BrowserLlmCatalog => ({
  providers: [{
    id: 'p',
    label: 'P',
    iconSvg: '',
    enabled: true,
    models: [{ id: 'm', label: 'M', enabled }],
  }],
})
const selection = { providerId: 'p', modelId: 'm' }

describe('revealSettled', () => {
  const settled = {
    activeSessionId: 's1',
    sessions: [{ sessionId: 's1' }],
    catalog: catalog(),
    selection,
    catalogLoadEnded: false,
    initialized: false,
  }

  it('is settled when the list names the session and the picker names a model', () => {
    expect(revealSettled(settled)).toBe(true)
  })

  it('waits for the session list to arrive', () => {
    expect(sessionListed({ activeSessionId: 's1', sessions: [] })).toBe(false)
    expect(revealSettled({ ...settled, sessions: [] })).toBe(false)
  })

  it('takes a list without the shown session as settled', () => {
    expect(sessionListed({ activeSessionId: 's1', sessions: [{ sessionId: 's2' }] })).toBe(true)
  })

  it('has no session to wait for when none is shown', () => {
    expect(sessionListed({ activeSessionId: '', sessions: [] })).toBe(true)
  })

  const loading = { catalogLoadEnded: false, initialized: false }

  it('waits for a selection and a catalog that has it while the session is not built', () => {
    expect(modelNamed({ ...loading, catalog: catalog(), selection: undefined })).toBe(false)
    expect(modelNamed({ ...loading, catalog: null, selection })).toBe(false)
    expect(modelNamed({ ...loading, catalog: catalog(false), selection })).toBe(false)
  })

  it('stops waiting for a model once the catalog load ended with none', () => {
    expect(modelNamed({ ...loading, catalog: null, selection: undefined, catalogLoadEnded: true })).toBe(true)
  })

  it('takes a built session with a catalog as settled, named model or not', () => {
    expect(modelNamed({ ...loading, initialized: true, catalog: catalog(), selection: undefined })).toBe(true)
    expect(modelNamed({ ...loading, initialized: true, catalog: catalog(false), selection })).toBe(true)
    expect(modelNamed({ ...loading, initialized: true, catalog: null, selection })).toBe(false)
  })
})

describe('useGuestReadySignal and the frame', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  // The page draws the frame that holds the content.
  const drawFrame = () => act(() => { vi.advanceTimersByTime(FRAME_DRAWN_CAP_MS) })

  // An initialized, empty session: the content gate passes at once.
  const shownState = {
    status: 'ready',
    snapshot: { initialized: true, messageCount: 0 },
    transcriptMessages: [],
    liveEvents: [],
    lastError: null,
    pendingPrompt: null,
    pendingPromptId: null,
  } as unknown as BrowserRuntimeClientState
  const input = (overrides: Partial<GuestReadySignalInput>): GuestReadySignalInput => ({
    activeState: shownState,
    threadWelcomeUnmounted: true,
    bodyHydrated: true,
    activeSessionId: 's1',
    sessions: [] as LocalSessionEntry[],
    runtimeConnected: true,
    frameSettled: false,
    ...overrides,
  })

  it('signals once the frame settles after the content', () => {
    const onGuestFullyReady = vi.fn()
    const { rerender } = renderHook(props => useGuestReadySignal(props), {
      initialProps: input({ onGuestFullyReady }),
    })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    rerender(input({ onGuestFullyReady, frameSettled: true }))
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    drawFrame()
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  it('signals at the cap when the frame never settles', () => {
    const onGuestFullyReady = vi.fn()
    renderHook(props => useGuestReadySignal(props), { initialProps: input({ onGuestFullyReady }) })
    act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS - 1) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    drawFrame()
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  it('does not start the cap before the content is shown', () => {
    const onGuestFullyReady = vi.fn()
    const loading = { ...shownState, snapshot: null, status: 'initializing' } as unknown as BrowserRuntimeClientState
    const { rerender } = renderHook(props => useGuestReadySignal(props), {
      initialProps: input({ onGuestFullyReady, activeState: loading }),
    })
    act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS * 3) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    rerender(input({ onGuestFullyReady }))
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS) })
    drawFrame()
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  describe('the limit of the wait for the shown session', () => {
    const opening = { ...shownState, snapshot: null, status: 'initializing' } as unknown as BrowserRuntimeClientState
    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))
    afterEach(() => vi.restoreAllMocks())
    const mount = (overrides: Partial<GuestReadySignalInput>) => {
      const onGuestFullyReady = vi.fn()
      const { rerender } = renderHook(props => useGuestReadySignal(props), {
        initialProps: input({ onGuestFullyReady, activeState: opening, ...overrides }),
      })
      return { onGuestFullyReady, rerender: (next: Partial<GuestReadySignalInput>) => rerender(input({ onGuestFullyReady, ...next })) }
    }

    it('signals at it for a session that never attaches, counted from the connection, and says so once', () => {
      const { onGuestFullyReady, rerender } = mount({ runtimeConnected: false })
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS * 3) })
      expect(onGuestFullyReady).not.toHaveBeenCalled()
      rerender({ activeState: opening })
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS - 1) })
      expect(onGuestFullyReady).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
      expect(console.warn).toHaveBeenCalledTimes(1)
    })

    it('counts from the error of a session whose connection never brought the list', () => {
      const { onGuestFullyReady } = mount({ runtimeConnected: false, activeState: { ...opening, status: 'error' } })
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
    })

    it('leaves a session that attaches before it alone', () => {
      const { onGuestFullyReady, rerender } = mount({})
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS - 10) })
      rerender({ frameSettled: true })
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
      expect(console.warn).not.toHaveBeenCalled()
    })

    it('marks a session that comes after it', () => {
      const { onGuestFullyReady, rerender } = mount({})
      act(() => { vi.advanceTimersByTime(SESSION_WAIT_LIMIT_MS) })
      drawFrame()
      const seam = () => (globalThis as { __NEXUS_E2E_BOOT_DISMISS__?: Record<string, unknown> }).__NEXUS_E2E_BOOT_DISMISS__
      expect(seam()).toMatchObject({ sessionWaitOver: true })
      expect(seam()?.sessionCameLate).toBeUndefined()
      rerender({})
      expect(seam()?.sessionCameLate).toBe(true)
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
    })

    it('is not waited for when the session could not open', () => {
      const { onGuestFullyReady } = mount({ activeState: { ...opening, status: 'error', openFailed: true }, frameSettled: true })
      act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
      expect(console.warn).not.toHaveBeenCalled()
    })
  })

  it('waits while the shown session is back on its loading page', () => {
    const onGuestFullyReady = vi.fn()
    const skeleton = registerLoadingSkeleton('s1')
    try {
      skeleton.report(true)
      renderHook(props => useGuestReadySignal(props), {
        initialProps: input({ onGuestFullyReady, frameSettled: true }),
      })
      // Frames run every 16 ms under fake timers: a signal held only by the frame wait would go.
      act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS / 2) })
      expect(onGuestFullyReady).not.toHaveBeenCalled()
      act(() => { skeleton.report(false) })
      act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
    } finally {
      skeleton.release()
    }
  })

  it('signals at the cap even when the loading page stays', () => {
    const onGuestFullyReady = vi.fn()
    const skeleton = registerLoadingSkeleton('s1')
    try {
      skeleton.report(true)
      renderHook(props => useGuestReadySignal(props), {
        initialProps: input({ onGuestFullyReady, frameSettled: true }),
      })
      act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS) })
      drawFrame()
      expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
    } finally {
      skeleton.release()
    }
  })

  it("signals once a settled frame's conversation has held still", () => {
    const onGuestFullyReady = vi.fn()
    renderHook(props => useGuestReadySignal(props), {
      initialProps: input({ onGuestFullyReady, frameSettled: true }),
    })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    drawFrame()
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })
})

describe('afterFrameDrawn', () => {
  let frames: FrameRequestCallback[]
  beforeEach(() => {
    vi.useFakeTimers()
    frames = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const drawOne = () => frames.splice(0).forEach(cb => cb(0))

  it('waits for the second frame from the call', () => {
    const done = vi.fn()
    afterFrameDrawn(done)
    drawOne()
    expect(done).not.toHaveBeenCalled()
    drawOne()
    expect(done).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalledWith('frame')
    vi.advanceTimersByTime(FRAME_DRAWN_CAP_MS)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('calls nothing once cancelled', () => {
    const done = vi.fn()
    const cancel = afterFrameDrawn(done)
    cancel()
    drawOne()
    drawOne()
    vi.advanceTimersByTime(FRAME_DRAWN_CAP_MS)
    expect(done).not.toHaveBeenCalled()
  })

  it('goes on at the cap when the page draws no frame', () => {
    const done = vi.fn()
    afterFrameDrawn(done)
    vi.advanceTimersByTime(FRAME_DRAWN_CAP_MS - 1)
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(done).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalledWith('cap')
    drawOne()
    drawOne()
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('goes on at once when the page is hidden, with no timer and no frame', async () => {
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      const done = vi.fn()
      afterFrameDrawn(done)
      expect(done).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      expect(frames).toHaveLength(0)
      await Promise.resolve()
      expect(done).toHaveBeenCalledTimes(1)
      expect(done).toHaveBeenCalledWith('hidden')
    } finally {
      hidden.mockRestore()
    }
  })

  it('calls nothing on a hidden page once cancelled', async () => {
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      const done = vi.fn()
      afterFrameDrawn(done)()
      await Promise.resolve()
      expect(done).not.toHaveBeenCalled()
    } finally {
      hidden.mockRestore()
    }
  })
})

describe('useGuestReadySignal and the drawn frame', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('holds the signal until a frame with the content is drawn', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    const onGuestFullyReady = vi.fn()
    renderHook(props => useGuestReadySignal(props), {
      initialProps: {
        activeState: {
          status: 'ready',
          snapshot: { initialized: true, messageCount: 0 },
          transcriptMessages: [],
          liveEvents: [],
          lastError: null,
          pendingPrompt: null,
          pendingPromptId: null,
        } as unknown as BrowserRuntimeClientState,
        threadWelcomeUnmounted: true,
        bodyHydrated: true,
        activeSessionId: 's1',
        sessions: [] as LocalSessionEntry[],
        runtimeConnected: true,
        frameSettled: true,
        onGuestFullyReady,
      },
    })
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { frames.splice(0).forEach(cb => cb(0)) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { frames.splice(0).forEach(cb => cb(0)) })
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  it('does not signal from a page that went away while it waited for the frame', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const onGuestFullyReady = vi.fn()
    const { unmount } = renderHook(props => useGuestReadySignal(props), {
      initialProps: {
        activeState: {
          status: 'ready',
          snapshot: { initialized: true, messageCount: 0 },
          transcriptMessages: [],
          liveEvents: [],
          lastError: null,
          pendingPrompt: null,
          pendingPromptId: null,
        } as unknown as BrowserRuntimeClientState,
        threadWelcomeUnmounted: true,
        bodyHydrated: true,
        activeSessionId: 's1',
        sessions: [] as LocalSessionEntry[],
        runtimeConnected: true,
        frameSettled: true,
        onGuestFullyReady,
      },
    })
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    unmount()
    act(() => { vi.advanceTimersByTime(FRAME_DRAWN_CAP_MS) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
  })
})

describe('useConversationLayoutQuiet', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  // The shown session's viewport, with a height the test moves.
  function mountViewport(sessionId: string) {
    const section = document.createElement('section')
    section.setAttribute('data-session-section', sessionId)
    const viewport = document.createElement('div')
    viewport.className = 'aui-thread-viewport'
    section.appendChild(viewport)
    document.body.appendChild(section)
    const layout = { height: 1000 }
    Object.defineProperty(viewport, 'scrollHeight', { get: () => layout.height })
    return layout
  }

  it('waits while the conversation still grows, then holds while it watches', () => {
    const layout = mountViewport('s1')
    const { result, rerender } = renderHook(({ watching }) => useConversationLayoutQuiet(watching, 's1'), {
      initialProps: { watching: true },
    })
    for (let i = 0; i < 6; i++) {
      layout.height += 400
      act(() => { vi.advanceTimersByTime(50) })
      expect(result.current).toBe(false)
    }
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    expect(result.current).toBe(true)
    layout.height += 400
    rerender({ watching: true })
    act(() => { vi.advanceTimersByTime(100) })
    expect(result.current).toBe(true)
  })

  it('turns false again when it stops watching', () => {
    mountViewport('s1')
    const { result, rerender } = renderHook(({ watching }) => useConversationLayoutQuiet(watching, 's1'), {
      initialProps: { watching: true },
    })
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    expect(result.current).toBe(true)
    rerender({ watching: false })
    expect(result.current).toBe(false)
  })

  it('does not start before it watches', () => {
    mountViewport('s1')
    const { result } = renderHook(() => useConversationLayoutQuiet(false, 's1'))
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS * 4) })
    expect(result.current).toBe(false)
  })
})

describe('a conversation shown while another request has failed', () => {
  it.each([
    ['open', { initialized: true }, true],
    ['still connecting its servers', { initialized: false, uiReady: true }, true],
    ['without a runtime', { initialized: false }, false],
  ])('%s', (_name, runtime, expected) => {
    const thread = registerLoadingSkeleton('failed-request')
    const { result } = renderHook(() =>
      useConversationShown({ status: 'error', snapshot: { messageCount: 2, ...runtime } }, 'failed-request'))
    act(() => thread.report(false))
    expect(result.current).toBe(expected)
    act(() => thread.release())
  })
})
