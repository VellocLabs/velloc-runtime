// @vitest-environment happy-dom
/**
 * A repeated open reaching the app window that is already there (F-24): only
 * the page in front takes it, and what it does with a call that is running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'

import { clearVoiceCall, publishVoiceCall } from '../browser/webview/remote/activeVoiceCall'
import { showVoiceLaunch, useAppWindowLaunch } from '../browser/webview/remote/useAppWindowLaunch'
import { voiceLaunchSession, voiceLaunchesReceived } from '../browser/webview/remote/voiceLaunch'

const launch = { sessionId: 's-1', mode: 'talk' as const }
const owner = {}

function callIn(sessionId: string) {
  const end = vi.fn()
  publishVoiceCall({ owner, sessionId, onScreen: true, mode: 'listening', muted: false, failure: null, setMuted: () => {}, end })
  return end
}

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  clearVoiceCall(owner)
  cleanup()
  vi.restoreAllMocks()
})

describe('taking a launch', () => {
  function page() {
    let announce: (id: unknown) => void = () => {}
    const request = vi.fn(async () => ({ taken: true, voice: launch }))
    const connection = {
      request,
      subscribe: (_topic: string, listener: (event: unknown) => void) => {
        announce = id => listener({ payload: { id } })
        return () => {}
      },
    }
    const runtimeConnection = async () => connection as never
    const opened = vi.fn()
    renderHook(() => useAppWindowLaunch(runtimeConnection, true, opened))
    return { request, opened, announce: (id: unknown) => announce(id) }
  }

  it('is for the page in front, which opens the session and starts voice there', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const { request, opened, announce } = page()
    await Promise.resolve()
    await Promise.resolve()
    announce(null)
    announce('l-1')
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('s-1'))
    expect(request.mock.calls).toEqual([['remote.takeAppLaunch', { id: 'l-1' }]])
    expect(voiceLaunchSession()).toBe('s-1')
  })

  it('waits for the focus that is on its way, and leaves it to others without it', async () => {
    vi.useFakeTimers()
    try {
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
      const { request, announce } = page()
      await vi.advanceTimersByTimeAsync(0)
      announce('l-1')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(request).not.toHaveBeenCalled()
      announce('l-2')
      focus.mockReturnValue(true)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      expect(request.mock.calls).toEqual([['remote.takeAppLaunch', { id: 'l-2' }]])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('showing it', () => {
  it('leaves the call of the same session running', () => {
    const end = callIn('s-1')
    const before = voiceLaunchesReceived()
    const open = vi.fn()
    showVoiceLaunch(launch, open)
    expect(open).toHaveBeenCalledWith('s-1')
    expect(end).not.toHaveBeenCalled()
    expect(voiceLaunchesReceived()).toBe(before)
  })

  it('ends the call of another session, and one that dictation follows', () => {
    const end = callIn('s-2')
    showVoiceLaunch(launch, () => {})
    expect(end).toHaveBeenCalledTimes(1)
    expect(voiceLaunchSession()).toBe('s-1')
    clearVoiceCall(owner)
    const same = callIn('s-1')
    showVoiceLaunch({ ...launch, mode: 'dictate' }, () => {})
    expect(same).toHaveBeenCalledTimes(1)
  })

  it('without voice only the window comes forward', () => {
    const open = vi.fn()
    showVoiceLaunch(null, open)
    expect(open).not.toHaveBeenCalled()
  })
})
