import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createPace, type Pace } from '../../../browser/modelShare/sharer/pace'

const going = new AbortController().signal

describe('the rate of one person', () => {
  let pace: Pace
  beforeEach(() => {
    vi.useFakeTimers()
    pace = createPace({ bytesPerSecond: 100, burstBytes: 200 }, 5_000, () => Date.now())
  })
  afterEach(() => vi.useRealTimers())

  const waited = async (person: string, signal = going): Promise<{ ms: number; missing: number }> => {
    const from = Date.now()
    const over = pace.wait(person, signal)
    await vi.runAllTimersAsync()
    return { missing: await over, ms: Date.now() - from }
  }

  it('lets a burst and one large message through, and the next one pays', async () => {
    pace.spend('ada', 200)
    expect(await waited('ada')).toEqual({ ms: 0, missing: 0 })
    pace.spend('ada', 300)
    expect(await waited('ada')).toEqual({ ms: 3_000, missing: 0 })
    expect(await waited('bob')).toEqual({ ms: 0, missing: 0 })
  })

  it('holds nobody longer than the limit and says what is missing', async () => {
    pace.spend('ada', 1_200)
    expect(await waited('ada')).toEqual({ ms: 5_000, missing: 5_000 })
    expect(await waited('ada')).toEqual({ ms: 5_000, missing: 0 })
  })

  it('saves up no more than the burst', async () => {
    pace.spend('ada', 1)
    vi.advanceTimersByTime(3_600_000)
    pace.spend('ada', 300)
    expect((await waited('ada')).ms).toBe(1_000)
  })

  it('ends the wait of a request that is given up', async () => {
    pace.spend('ada', 500)
    const abort = new AbortController()
    const over = pace.wait('ada', abort.signal)
    abort.abort()
    expect(await over).toBe(3_000)
  })

  it('is no wait at all without a rate', async () => {
    pace = createPace(undefined, 5_000, () => Date.now())
    pace.spend('ada', 1e12)
    expect(await waited('ada')).toEqual({ ms: 0, missing: 0 })
  })
})
