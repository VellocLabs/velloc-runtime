// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSessionManager } from '../browser/webview/useSessionManager'
import { __setTemplateChannelForTest } from '../prompting/templateRegistry'
import { createShellApplyDefaultToReusedSession } from '../browser/webview/shellSessionRequests'
import type {
  BrowserLlmCatalog,
  BrowserLlmSelection,
} from '../browser/bridge/browserBridgeProtocol'

// New Thread may hand back an existing empty session instead of minting one.
// That session's runtime booted on whatever was the default then, so it must
// be moved onto the CURRENT global default (model + effort), like a new one.

const BOOT = 'boot-session'
const PICK: BrowserLlmSelection = {
  providerId: 'provider-a',
  modelId: 'family-x@latest',
  thinkingTier: 'low',
}

function catalogWith(enabled: boolean): BrowserLlmCatalog {
  return {
    providers: [
      {
        id: 'provider-a',
        enabled: true,
        models: [{ id: 'family-x@latest', enabled }],
      },
    ],
  } as unknown as BrowserLlmCatalog
}

function flushMerge() {
  act(() => {
    vi.advanceTimersByTime(20)
  })
}


// A session that names no type is agent on beta (stable makes it code).
beforeEach(() => __setTemplateChannelForTest('beta'))
afterEach(() => __setTemplateChannelForTest(null))

describe('New Thread reusing an empty session takes the global default', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a reused empty session, and only a reused one', () => {
    const onReuseEmptySession = vi.fn()
    const { result } = renderHook(() =>
      useSessionManager({ openingSessionId: BOOT, onReuseEmptySession }),
    )

    let second = ''
    act(() => {
      second = result.current.openNewSession()
    })
    flushMerge()
    expect(second).not.toBe(BOOT)
    expect(onReuseEmptySession, 'a minted session is not a reuse').not.toHaveBeenCalled()

    let third = ''
    act(() => {
      third = result.current.openNewSession()
    })
    flushMerge()
    expect(third).toBe(BOOT)
    expect(onReuseEmptySession).toHaveBeenCalledTimes(1)
    expect(onReuseEmptySession).toHaveBeenCalledWith(BOOT)
  })

  it('applies the global default, effort included, to the reused session', () => {
    const setModelSelectionForSession = vi.fn(async () => {})
    const apply = createShellApplyDefaultToReusedSession(
      { current: PICK },
      { current: catalogWith(true) },
      setModelSelectionForSession,
    )
    apply(BOOT)
    expect(setModelSelectionForSession).toHaveBeenCalledWith(BOOT, PICK)
  })

  it('leaves the reused session alone while no global default is saved', () => {
    const setModelSelectionForSession = vi.fn(async () => {})
    const apply = createShellApplyDefaultToReusedSession(
      { current: null },
      { current: catalogWith(true) },
      setModelSelectionForSession,
    )
    apply(BOOT)
    expect(setModelSelectionForSession).not.toHaveBeenCalled()
  })

  it('leaves the reused session on its own model when the default is disabled', () => {
    const setModelSelectionForSession = vi.fn(async () => {})
    const apply = createShellApplyDefaultToReusedSession(
      { current: PICK },
      { current: catalogWith(false) },
      setModelSelectionForSession,
    )
    apply(BOOT)
    expect(setModelSelectionForSession).not.toHaveBeenCalled()
  })
})
