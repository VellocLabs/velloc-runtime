import { describe, expect, it } from 'vitest'
import {
  LEAVE_GRACE_MS,
  SessionReadTracker,
  firstMessageAfter,
  type ReadMarkRow,
} from '../browser/webview/sessionReadMarks'

// A background session that gets replies counts them as unread until opened;
// opening it reports where the unseen messages start; leaving it moves the
// mark to what was on screen. (F-17)

const row = (sessionId: string, replies: number | undefined, updatedAt: number): ReadMarkRow => ({
  sessionId,
  replies,
  updatedAt,
})
const counts = (tracker: SessionReadTracker, rows: ReadMarkRow[], active: string, now = 0) =>
  [...tracker.update(rows, active, now).unread]

describe('SessionReadTracker', () => {
  it('lists nothing as unread on first sight', () => {
    const tracker = new SessionReadTracker()
    const out = tracker.update([row('a', 1, 10), row('b', 4, 20)], 'a')
    expect(out.unread.size).toBe(0)
    expect(out.unseenSince.size).toBe(0)
  })

  it('counts the replies a background session got since its mark', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 4, 20)], 'a')
    expect(counts(tracker, [row('a', 1, 10), row('b', 5, 30)], 'a')).toEqual([['b', 1]])
    expect(counts(tracker, [row('a', 1, 10), row('b', 16, 40)], 'a')).toEqual([['b', 12]])
  })

  it('never counts the open session: it follows what is on screen', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 0, 5)], 'a')
    expect(tracker.update([row('a', 3, 40), row('b', 0, 5)], 'a').unread.size).toBe(0)
    // Leaving after seeing 3 replies: nothing is unread.
    expect(tracker.update([row('a', 3, 40), row('b', 0, 5)], 'b').unread.size).toBe(0)
  })

  it('opening an unread session reports the time it was seen up to, and reads it', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'a')
    tracker.update([row('a', 1, 10), row('b', 3, 30)], 'a')
    const opened = tracker.update([row('a', 1, 10), row('b', 3, 30)], 'b')
    expect(opened.unread.size).toBe(0)
    expect([...opened.unseenSince]).toEqual([['b', 20]])
    // Repeating the same update (a second render) reports the same.
    expect([...tracker.update([row('a', 1, 10), row('b', 3, 30)], 'b').unseenSince]).toEqual([['b', 20]])
  })

  it('drops the divider time on leaving, and a later visit starts from where it was left', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'a', 0)
    tracker.update([row('a', 1, 10), row('b', 3, 30)], 'b', 0)
    expect(tracker.update([row('a', 1, 10), row('b', 3, 30)], 'a', 0).unseenSince.size).toBe(0)
    const after = LEAVE_GRACE_MS
    expect(counts(tracker, [row('a', 1, 10), row('b', 4, 50)], 'a', after)).toEqual([['b', 1]])
    const back = tracker.update([row('a', 1, 10), row('b', 4, 50)], 'b', after)
    expect([...back.unseenSince]).toEqual([['b', 30]])
  })

  it('opening a read session reports no divider time', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'a')
    expect(tracker.update([row('a', 1, 10), row('b', 2, 20)], 'b').unseenSince.size).toBe(0)
  })

  it('keeps the same counts object while they are unchanged', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20), row('c', 1, 5)], 'a')
    const first = tracker.update([row('a', 1, 10), row('b', 3, 30), row('c', 1, 5)], 'a')
    const again = tracker.update([row('a', 1, 10), row('b', 3, 30), row('c', 1, 5)], 'c')
    expect(again.unread).toBe(first.unread)
  })
})

describe('SessionReadTracker edges', () => {
  it('takes the first count it sees as read, also for a row listed before its count', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', undefined, 20)], 'a')
    expect(tracker.update([row('a', 1, 10), row('b', 7, 20)], 'a').unread.size).toBe(0)
    expect(counts(tracker, [row('a', 1, 10), row('b', 8, 30)], 'a')).toEqual([['b', 1]])
  })

  it('keeps the last count while the runtime stops publishing one', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'a')
    tracker.update([row('a', 1, 10), row('b', 4, 30)], 'a')
    expect(counts(tracker, [row('a', 1, 10), row('b', undefined, 30)], 'a')).toEqual([['b', 2]])
  })

  it('moves the mark down when the count drops (clear, compaction)', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 6, 20)], 'a')
    expect(tracker.update([row('a', 1, 10), row('b', 0, 30)], 'a').unread.size).toBe(0)
    expect(counts(tracker, [row('a', 1, 10), row('b', 2, 40)], 'a')).toEqual([['b', 2]])
  })

  it('counts a just-left session update as seen within the grace, and unread after it', () => {
    const tracker = new SessionReadTracker()
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'a', 1_000)
    tracker.update([row('a', 1, 10), row('b', 2, 20)], 'b', 1_000)
    const lagging = tracker.update([row('a', 2, 15), row('b', 2, 20)], 'b', 1_000 + LEAVE_GRACE_MS - 1)
    expect(lagging.unread.size).toBe(0)
    expect(counts(tracker, [row('a', 3, 30), row('b', 2, 20)], 'b', 1_000 + LEAVE_GRACE_MS)).toEqual([['a', 1]])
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
