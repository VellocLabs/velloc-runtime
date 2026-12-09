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
import { useGuestReadySignal, type GuestReadySignalInput } from '../browser/webview/useGuestReadySignal'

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
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  it('signals at the cap when the frame never settles', () => {
    const onGuestFullyReady = vi.fn()
    renderHook(props => useGuestReadySignal(props), { initialProps: input({ onGuestFullyReady }) })
    act(() => { vi.advanceTimersByTime(REVEAL_SETTLE_CAP_MS - 1) })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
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
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
  })

  it("signals once a settled frame's conversation has held still", () => {
    const onGuestFullyReady = vi.fn()
    renderHook(props => useGuestReadySignal(props), {
      initialProps: input({ onGuestFullyReady, frameSettled: true }),
    })
    expect(onGuestFullyReady).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS + 50) })
    expect(onGuestFullyReady).toHaveBeenCalledTimes(1)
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

  it('waits while the conversation still grows, then latches', () => {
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

  it('does not start before it watches', () => {
    mountViewport('s1')
    const { result } = renderHook(() => useConversationLayoutQuiet(false, 's1'))
    act(() => { vi.advanceTimersByTime(LAYOUT_QUIET_MS * 4) })
    expect(result.current).toBe(false)
  })
})
