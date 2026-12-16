// The picker's shown choice on a mid-size window whose own threshold is not a
// fixed option (F-3).
import { describe, expect, it, vi } from 'vitest'

vi.mock('../engine/contextWindow.js', () => ({
  contextWindowOf: () => 272_000,
  outputBudgetOf: () => 64_000,
}))

const { shownChoice, recommendedWindow } = await import('../context/compaction/windowChoice')

describe('auto-compact shown choice, 272K window', () => {
  it('reads auto while unsaved: auto compacts near 239K, the widest fixed window at 200K', () => {
    expect(recommendedWindow('mid')).toBe(200_000)
    expect(shownChoice('auto', 'mid')).toBe('auto')
    expect(shownChoice(200_000, 'mid')).toBe(200_000)
  })
})
