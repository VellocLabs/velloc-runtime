import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { APP_START_WAIT_MS, createAppStart } from '../browser/runtimeHub/appStart'

describe('whether the runtime came with the app', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('is what the runtime host page said first, before or after it is asked', async () => {
    const early = createAppStart()
    early.told(true)
    early.told(false)
    expect(await early.answer()).toBe(true)
    const late = createAppStart()
    const asked = late.answer()
    late.told(false)
    late.told(true)
    expect([await asked, await late.answer()]).toEqual([false, false])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tells the page when it was used, also one that comes later', () => {
    const appStart = createAppStart()
    const [first, second] = [vi.fn(), vi.fn()]
    appStart.told(true, first)
    expect(first).not.toHaveBeenCalled()
    appStart.used()
    appStart.told(true, second)
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1])
  })

  it('is no when the page never comes, counted from when it is asked', async () => {
    const appStart = createAppStart()
    await vi.advanceTimersByTimeAsync(APP_START_WAIT_MS)
    const answered = vi.fn()
    void appStart.answer().then(answered)
    await vi.advanceTimersByTimeAsync(APP_START_WAIT_MS - 1)
    expect(answered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toHaveBeenCalledWith(false)
  })
})
