import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RELAY_BEAT_MS, RELAY_IDLE_BEAT_MS, askRelay, watchRelay } from '../../browser/modelShare/relayBeat'
import { Link } from './channel/harness'

let link: Link
let asked: number
let passedOn: unknown[]
let isThere: boolean

beforeEach(() => {
  vi.useFakeTimers()
  link = new Link()
  asked = 0
  passedOn = []
  isThere = true
  link.sharer.addEventListener('message', ({ data }) => passedOn.push(data))
  link.tamper = (_from, message) => {
    if (message !== 'ping') return [message]
    asked += 1
    if (isThere) link.inject('consumer', 'pong')
    return []
  }
})
afterEach(() => void vi.useRealTimers())

describe('the way to the relay', () => {
  it('is asked for every 45 seconds, and the other side hears nothing of it', async () => {
    watchRelay(link.consumer.surface, () => true)
    await vi.advanceTimersByTimeAsync(3 * RELAY_BEAT_MS)
    expect([RELAY_BEAT_MS, asked, passedOn]).toEqual([45_000, 3, []])
    expect(link.consumer.readyState).toBe(1)
  })

  it('is asked for within a minute, then every ten minutes while nothing is under way, and at the next beat once something is', async () => {
    let isBusy = false
    watchRelay(link.consumer.surface, () => isBusy)
    await vi.advanceTimersByTimeAsync(RELAY_BEAT_MS)
    expect(asked).toBe(1)
    await vi.advanceTimersByTimeAsync(RELAY_IDLE_BEAT_MS - RELAY_BEAT_MS)
    expect(asked).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * RELAY_BEAT_MS)
    expect([RELAY_IDLE_BEAT_MS, asked]).toEqual([600_000, 2])
    isBusy = true
    await vi.advanceTimersByTimeAsync(RELAY_BEAT_MS)
    expect(asked).toBe(3)
  })

  it('is closed one beat after a question without an answer, also when idle', async () => {
    watchRelay(link.consumer.surface, () => false)
    isThere = false
    await vi.advanceTimersByTimeAsync(RELAY_IDLE_BEAT_MS + 2 * RELAY_BEAT_MS)
    expect([asked, link.consumer.readyState]).toEqual([1, 3])
  })

  it('is closed when an answer does not come before the next question', async () => {
    watchRelay(link.consumer.surface, () => true)
    await vi.advanceTimersByTimeAsync(RELAY_BEAT_MS)
    isThere = false
    await vi.advanceTimersByTimeAsync(2 * RELAY_BEAT_MS)
    expect(link.consumer.readyState).toBe(3)
    await vi.advanceTimersByTimeAsync(5 * RELAY_BEAT_MS)
    expect(asked).toBe(2)
  })

  it('answers once asked, or is taken for gone', async () => {
    const first = askRelay(link.consumer.surface, 1_000)
    await vi.advanceTimersByTimeAsync(10)
    await expect(first).resolves.toBeUndefined()
    isThere = false
    const second = expect(askRelay(link.consumer.surface, 1_000)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1_000)
    await second
    link.consumer.close(1000)
    await expect(askRelay(link.consumer.surface, 1_000)).rejects.toThrow()
  })
})
