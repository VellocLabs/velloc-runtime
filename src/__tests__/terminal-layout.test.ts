// @vitest-environment happy-dom
/**
 * The remembered terminal tabs and the page's slots (F-31): sanitizing, the
 * per-session memory in the session's view, blank tabs that turn into
 * terminals in place, and the tab order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EMPTY_SLOTS,
  markPlaceholderStarting,
  numberTabs,
  orderedKeys,
  placeholderStarted,
  readSessionTerminals,
  rememberSessionTerminals,
  rememberTabNumbers,
  removePlaceholder,
  resetTerminalSlotsForTests,
  restorePlaceholders,
  sessionSlots,
  subscribeTerminalSlots,
} from '@/browser/webview/terminal/terminalLayout'
import { TERMINAL_MEMORY_MAX_SLOTS, sanitizeSessionTerminals } from '@/browser/webview/terminal/terminalMemory'
import { getSessionView, resetSessionViewsForTests } from '@/browser/webview/sessionView/sessionViewStore'

/** A Storage stand-in: the environment's localStorage lacks the methods the store calls. */
function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: key => map.get(key) ?? null,
    key: index => Array.from(map.keys())[index] ?? null,
    removeItem: key => {
      map.delete(key)
    },
    setItem: (key, value) => {
      map.set(key, String(value))
    },
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', fakeStorage())
  resetSessionViewsForTests(() => 10)
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetTerminalSlotsForTests()
})

describe('sanitizeSessionTerminals', () => {
  it('keeps well-formed slots and drops the rest', () => {
    expect(sanitizeSessionTerminals({ slots: [{ shell: 'pwsh' }, { shell: null }, { shell: 'Bad Shell!' }, 'junk'], active: 1 }))
      .toEqual({ slots: [{ shell: 'pwsh' }, { shell: null }, { shell: null }], active: 1 })
    // An active index out of range falls back to the last slot.
    expect(sanitizeSessionTerminals({ slots: [{ shell: 'cmd' }], active: 9 })).toEqual({ slots: [{ shell: 'cmd' }], active: 0 })
  })

  it('anything that is not a memory is null', () => {
    expect(sanitizeSessionTerminals(null)).toBeNull()
    expect(sanitizeSessionTerminals({ slots: 'nope' })).toBeNull()
  })

  it('caps the slots per session', () => {
    const slots = Array.from({ length: TERMINAL_MEMORY_MAX_SLOTS + 4 }, () => ({ shell: 'pwsh' }))
    expect(sanitizeSessionTerminals({ slots })?.slots).toHaveLength(TERMINAL_MEMORY_MAX_SLOTS)
  })
})

describe('the per-session memory', () => {
  it("remembers in the session's view and reads back", () => {
    rememberSessionTerminals('s1', [{ shell: 'pwsh' }, { shell: 'cmd' }], 1)
    expect(readSessionTerminals('s1')).toEqual({ slots: [{ shell: 'pwsh' }, { shell: 'cmd' }], active: 1 })
    expect(getSessionView('s1')?.terminal).toEqual({ slots: [{ shell: 'pwsh' }, { shell: 'cmd' }], active: 1 })
    expect(readSessionTerminals('s2')).toBeUndefined()
  })

  it('an unchanged write leaves the view alone', () => {
    rememberSessionTerminals('s1', [{ shell: 'pwsh' }], 0)
    const before = getSessionView('s1')
    rememberSessionTerminals('s1', [{ shell: 'pwsh' }], 0)
    expect(getSessionView('s1')).toBe(before)
  })
})

describe('the page slots', () => {
  it('restores blank tabs, starts one in place, removes another, and tells its subscribers', () => {
    let notified = 0
    const release = subscribeTerminalSlots(() => notified++)
    const ids = restorePlaceholders('s1', ['pwsh', null, 'cmd'])
    expect(ids).toHaveLength(3)
    const first = sessionSlots('s1')
    expect(first.order).toEqual(ids)
    expect(first.placeholders.map(placeholder => placeholder.shell)).toEqual(['pwsh', null, 'cmd'])
    expect(notified).toBe(1)
    // The same object until something changes.
    expect(sessionSlots('s1')).toBe(first)

    markPlaceholderStarting('s1', ids[1]!, true)
    expect(sessionSlots('s1').placeholders[1]?.starting).toBe(true)
    markPlaceholderStarting('s1', ids[1]!, true)
    expect(notified).toBe(2)

    placeholderStarted('s1', ids[1]!, 'term_x')
    expect(sessionSlots('s1').order).toEqual([ids[0], 'term_x', ids[2]])
    expect(sessionSlots('s1').placeholders.map(placeholder => placeholder.id)).toEqual([ids[0], ids[2]])

    removePlaceholder('s1', ids[0]!)
    expect(sessionSlots('s1').order).toEqual(['term_x', ids[2]])
    // Another session is untouched.
    expect(sessionSlots('s2').placeholders).toHaveLength(0)
    release()
  })

  it('numberTabs gives new tabs the next number, keeps the numbers of the rest, and starts over when none is left', () => {
    const three = numberTabs({}, ['a', 'b', 'c'])
    expect(three).toEqual({ a: 1, b: 2, c: 3 })
    // Closing the middle tab leaves 1 and 3; the next new tab is 4, not 3.
    const twoLeft = numberTabs(three, ['a', 'c'])
    expect(twoLeft).toEqual({ a: 1, c: 3 })
    expect(numberTabs(twoLeft, ['a', 'c', 'd'])).toEqual({ a: 1, c: 3, d: 4 })
    // Reordering changes no number.
    expect(numberTabs(twoLeft, ['c', 'a'])).toEqual({ a: 1, c: 3 })
    expect(numberTabs(twoLeft, [])).toEqual({})
    expect(numberTabs({}, ['e'])).toEqual({ e: 1 })
  })

  it('tab numbers live in the slots: a started placeholder keeps its number, a removed one frees it', () => {
    let notified = 0
    const release = subscribeTerminalSlots(() => notified++)
    const ids = restorePlaceholders('s1', [null, null])
    rememberTabNumbers('s1', { [ids[0]!]: 1, [ids[1]!]: 2 })
    expect(notified).toBe(2)
    // The same numbers again change nothing and tell nobody.
    rememberTabNumbers('s1', { [ids[1]!]: 2, [ids[0]!]: 1 })
    expect(notified).toBe(2)
    placeholderStarted('s1', ids[1]!, 'term_x')
    expect(sessionSlots('s1').numbers).toEqual({ [ids[0]!]: 1, term_x: 2 })
    removePlaceholder('s1', ids[0]!)
    expect(sessionSlots('s1').numbers).toEqual({ term_x: 2 })
    // With no tab shown the numbers are dropped, so the count starts over.
    rememberTabNumbers('s1', {})
    expect(sessionSlots('s1').numbers).toEqual({})
    // A session with nothing left at all keeps no entry.
    const lone = restorePlaceholders('s3', [null])
    rememberTabNumbers('s3', { [lone[0]!]: 1 })
    removePlaceholder('s3', lone[0]!)
    expect(sessionSlots('s3')).toBe(EMPTY_SLOTS)
    release()
  })

  it('orderedKeys keeps known keys in order and appends new live ids', () => {
    expect(orderedKeys(['p1', 'term_a', 'p2', 'gone'], ['term_a', 'term_b'], ['p1', 'p2'])).toEqual([
      'p1',
      'term_a',
      'p2',
      'term_b',
    ])
    expect(orderedKeys([], ['term_a'], [])).toEqual(['term_a'])
  })
})
