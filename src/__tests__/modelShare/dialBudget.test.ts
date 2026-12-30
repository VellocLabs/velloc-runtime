/** What a failed try to reach a sharer answers for, and for whom. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDialBudget, type DialBudget } from '../../browser/modelShare/dialBudget'

let budget: DialBudget
beforeEach(() => {
  vi.useFakeTimers()
  budget = createDialBudget()
})
afterEach(() => void vi.useRealTimers())

describe('two places at one sharer', () => {
  it('share that the sharer is not reached', () => {
    budget.guest('room', 'one').failed('sharer_offline', false)
    expect(budget.guest('room', 'two').held()).toBe('sharer_offline')
    expect(budget.guest('elsewhere', 'two').held()).toBeNull()
    vi.advanceTimersByTime(10_000)
    expect(budget.guest('room', 'two').held()).toBeNull()
  })

  it('do not share what the sharer said to one of them', () => {
    for (const word of ['revoked', 'expired', 'paused'] as const) {
      budget.guest('room', 'one').failed(word, false)
      expect(budget.guest('room', 'one').held()).toBe(word)
      expect(budget.guest('room', 'two').held()).toBeNull()
    }
  })

  it('do not share that the relay did not let one of them in, which it gives no reason for', () => {
    budget.guest('room', 'one').failed('sharer_offline', false, true)
    expect(budget.guest('room', 'one').held()).toBe('sharer_offline')
    expect(budget.guest('room', 'two').held()).toBeNull()
  })

  it('share what a person presses', () => {
    for (const place of ['one', 'two']) budget.guest('room', place).failed('revoked', false)
    expect(budget.guest('room', 'one').held(true)).toBeNull()
    expect(budget.guest('room', 'two').held(true)).toBe('revoked')
    vi.advanceTimersByTime(5_000)
    expect(budget.guest('room', 'two').held(true)).toBeNull()
  })
})

describe('a failed try', () => {
  it('costs a press only while it still answers', () => {
    const pace = budget.guest('room', 'one')
    for (let i = 0; i < 10; i += 1) {
      pace.failed('sharer_offline', false)
      expect(pace.held(true)).toBeNull()
      vi.advanceTimersByTime(5_000)
    }
    pace.failed('sharer_offline', false)
    expect(pace.held(true)).toBe('sharer_offline')
    expect(pace.heldMs()).toBe(60_000)
    vi.advanceTimersByTime(60_000)
    expect([pace.held(true), pace.heldMs()]).toEqual([null, 0])
  })

  it('answers for nothing once the clock was set back', () => {
    const pace = budget.guest('room', 'one')
    pace.failed('relay_unreachable', false)
    expect(pace.held(true)).toBeNull()
    budget.control.failed(600_000)
    budget.control.presses.take()
    vi.setSystemTime(Date.now() - 8 * 3_600_000)
    expect([pace.held(), pace.heldMs(), budget.control.owedMs(), budget.control.presses.waitMs()]).toEqual([null, 0, 0, 0])
  })
})
