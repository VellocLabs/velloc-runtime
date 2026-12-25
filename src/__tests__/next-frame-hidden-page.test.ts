// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextFrame } from '../browser/webview/revealThreadMessage'

// A hidden page draws no frames and holds its timers to one wake-up a second,
// so the one-frame wait there is one task and asks for neither.

describe('nextFrame on a hidden page', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('resolves in a task without a frame request or a timer', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const frame = vi.fn()
    vi.stubGlobal('requestAnimationFrame', frame)
    const timer = vi.spyOn(globalThis, 'setTimeout')
    let resolved = false
    const wait = nextFrame().then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)
    await wait
    expect(frame).not.toHaveBeenCalled()
    expect(timer).not.toHaveBeenCalled()
  })

  it('asks for a frame, with the 50 ms fallback, on a visible page', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    const timer = vi.spyOn(globalThis, 'setTimeout')
    const wait = nextFrame()
    expect(frames).toHaveLength(1)
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 50)
    frames[0](0)
    await wait
  })
})
