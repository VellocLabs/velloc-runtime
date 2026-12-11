import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGE_TICK_MS, ageClockNow, subscribeAgeClock } from '../utils/humanize/ageClock'

describe('subscribeAgeClock', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ticks every subscriber from one timer, and stops with the last', () => {
    vi.useFakeTimers()
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = subscribeAgeClock(first)
    const stopSecond = subscribeAgeClock(second)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(AGE_TICK_MS)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    stopFirst()
    vi.advanceTimersByTime(AGE_TICK_MS)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)

    stopSecond()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads one time between ticks, and moves with each tick', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 5, 4, 12, 0, 0))
    const stop = subscribeAgeClock(() => {})
    const before = ageClockNow().getTime()
    vi.setSystemTime(new Date(2026, 5, 4, 12, 0, 5))
    expect(ageClockNow().getTime(), 'no tick yet').toBe(before)
    vi.advanceTimersByTime(AGE_TICK_MS)
    expect(ageClockNow().getTime()).toBe(Date.now())
    stop()
  })
})
