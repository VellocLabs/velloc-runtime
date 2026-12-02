import { describe, expect, it } from 'vitest'
import {
  LEAVE_GRACE_MS,
  SessionReadTracker,
  firstMessageAfter,
  type ReadMarkRow,
} from '../browser/webview/sessionReadMarks'

// A background session that gets new assistant text is unread until opened;
// opening it reports where the unseen messages start; leaving it moves the
// mark to what was on screen. (F-17)

const row = (sessionId: string, previewText: string, updatedAt: number): ReadMarkRow => ({
  sessionId,
  previewText,
  updatedAt,
})

describe('SessionReadTracker', () => {
  it('lists nothing as unread on first sight', () => {
    const tracker = new SessionReadTracker()
    const out = tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a')
    expect([...out.unread]).toEqual([])
    expect(out.unseenSince.size).toBe(0)
  })

  it('marks a background session unread when its text changes past the mark', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a')
    const out = tracker.update([row('a', 'hi', 10), row('b', 'new reply', 30)], 'a')
    expect([...out.unread]).toEqual(['b'])
  })

  it('ignores a changed text whose time did not move, and a time change with the same text', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a')
    expect(tracker.update([row('a', 'hi', 10), row('b', 'other', 20)], 'a').unread.size).toBe(0)
    expect(tracker.update([row('a', 'hi', 10), row('b', 'yo', 25)], 'a').unread.size).toBe(0)
  })

  it('never marks the open session unread: it follows what is on screen', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10)], 'a')
    expect(tracker.update([row('a', 'more', 40)], 'a').unread.size).toBe(0)
    // Leaving after seeing `more` at 40: nothing new is unread.
    expect(tracker.update([row('a', 'more', 40), row('b', '', 0)], 'b').unread.size).toBe(0)
  })

  it('opening an unread session reports the time it was seen up to, and reads it', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a')
    tracker.update([row('a', 'hi', 10), row('b', 'reply', 30)], 'a')
    const opened = tracker.update([row('a', 'hi', 10), row('b', 'reply', 30)], 'b')
    expect(opened.unread.size).toBe(0)
    expect([...opened.unseenSince]).toEqual([['b', 20]])
    // Repeating the same update (a second render) reports the same.
    expect([...tracker.update([row('a', 'hi', 10), row('b', 'reply', 30)], 'b').unseenSince]).toEqual([
      ['b', 20],
    ])
  })

  it('drops the divider time on leaving, and a later visit starts from where it was left', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a', 0)
    tracker.update([row('a', 'hi', 10), row('b', 'reply', 30)], 'b', 0)
    const left = tracker.update([row('a', 'hi', 10), row('b', 'reply', 30)], 'a', 0)
    expect(left.unseenSince.size).toBe(0)
    const after = LEAVE_GRACE_MS
    tracker.update([row('a', 'hi', 10), row('b', 'next', 50)], 'a', after)
    const back = tracker.update([row('a', 'hi', 10), row('b', 'next', 50)], 'b', after)
    expect([...back.unseenSince]).toEqual([['b', 30]])
  })

  it('opening a read session reports no divider time', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a')
    expect(tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'b').unseenSince.size).toBe(0)
  })

  it('keeps the same unread set while its members are unchanged', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20), row('c', 'x', 5)], 'a')
    const first = tracker.update([row('a', 'hi', 10), row('b', 'reply', 30), row('c', 'x', 5)], 'a')
    const again = tracker.update([row('a', 'hi', 10), row('b', 'reply', 30), row('c', 'x', 5)], 'c')
    expect(again.unread).toBe(first.unread)
  })
})

describe('SessionReadTracker edges', () => {
  it('follows a row listed before its summary instead of marking it unread', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), { sessionId: 'b' }], 'a', 0)
    expect(tracker.update([row('a', 'hi', 10), row('b', 'summary text', 50)], 'a', 0).unread.size).toBe(0)
    expect([...tracker.update([row('a', 'hi', 10), row('b', 'reply', 60)], 'a', 0).unread]).toEqual(['b'])
  })

  it('counts a just-left session update as seen within the grace, and unread after it', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'a', 1_000)
    tracker.update([row('a', 'hi', 10), row('b', 'yo', 20)], 'b', 1_000)
    const lagging = tracker.update([row('a', 'final', 15), row('b', 'yo', 20)], 'b', 1_000 + LEAVE_GRACE_MS - 1)
    expect(lagging.unread.size).toBe(0)
    const later = tracker.update([row('a', 'more', 30), row('b', 'yo', 20)], 'b', 1_000 + LEAVE_GRACE_MS)
    expect([...later.unread]).toEqual(['a'])
  })
})

describe('firstMessageAfter', () => {
  const at = (ms: number) => ({ createdAt: new Date(ms), metadata: { custom: { lineFrom: 1, lineTo: 1 } } })
  const synthetic = (ms: number) => ({ createdAt: new Date(ms) })

  it('finds the first row stamped after the mark', () => {
    expect(firstMessageAfter([at(10), at(20), at(30), at(40)], 20)).toBe(2)
  })

  it('reports none when nothing is newer', () => {
    expect(firstMessageAfter([at(10), at(20)], 20)).toBe(-1)
    expect(firstMessageAfter([], 0)).toBe(-1)
  })

  it("puts the divider after the person's own messages", () => {
    // Sent just before leaving: stamped after the mark, but already seen.
    const user = (ms: number) => ({ ...at(ms), role: 'user' })
    const reply = (ms: number) => ({ ...at(ms), role: 'assistant' })
    expect(firstMessageAfter([reply(10), user(25), reply(30), reply(40)], 20)).toBe(2)
    expect(firstMessageAfter([reply(10), user(25)], 20)).toBe(-1)
  })

  it('counts a mod-sent prompt as unseen unless sent as the person', () => {
    const modPrompt = (ms: number, asUser?: true) => ({
      role: 'user',
      createdAt: new Date(ms),
      metadata: { custom: { lineFrom: 1, lineTo: 1, pluginPrompt: { plugin: 'm', ...(asUser ? { asUser } : {}) } } },
    })
    const reply = (ms: number) => ({ ...at(ms), role: 'assistant' })
    expect(firstMessageAfter([reply(10), modPrompt(25), reply(30)], 20)).toBe(1)
    expect(firstMessageAfter([reply(10), modPrompt(25, true), reply(30)], 20)).toBe(2)
  })

  it('passes over rows with no transcript entry, whose time is the client clock', () => {
    // A synthetic row stamped "now" among old rows does not pull the divider up.
    expect(firstMessageAfter([at(10), synthetic(99), at(20), at(30)], 20)).toBe(3)
    expect(firstMessageAfter([at(10), at(20), synthetic(99)], 20)).toBe(-1)
  })
})
