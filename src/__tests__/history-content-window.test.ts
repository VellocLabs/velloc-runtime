import { describe, expect, it } from 'vitest'
import type { ThreadMessageLike } from '@assistant-ui/react'

import {
  HISTORY_MATERIALIZE_CHUNK,
  HISTORY_RELEASE_DISTANCE,
  conversationRowIds,
  isRowMaterialized,
  nextWantedRows,
  windowMessages,
} from '../browser/webview/historyContentWindow'
import {
  INITIAL_ACTIVE_TAIL,
  MESSAGE_TAIL_KEEP,
  buildMessageSegments,
  collectKeptRows,
} from '../browser/webview/messageVirtualization'
import { shareRowsById, shareStructure } from '../browser/webview/structuralSharing'
import { convertTranscriptToThreadMessages } from '../browser/webview/assistantUiAdapter'
import type { Message } from '../runtime/RuntimeTypes'

/**
 * The UI's history window: assistant-ui is handed only the rows the virtualizer keeps, as the same objects, and
 * a turn-boundary reconversion reuses every unchanged row object.
 */

const row = (id: string, parts = 3): ThreadMessageLike => ({
  id,
  role: 'assistant',
  content: Array.from({ length: parts }, (_, i) => ({
    type: 'text' as const,
    text: `${id} part ${i}`,
  })),
  metadata: { custom: { lineFrom: 1, lineTo: 2 } },
})

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => row(`m${i}`))

describe('isRowMaterialized', () => {
  it('always materializes the tail, published or not', () => {
    const count = 100
    const wanted = new Set([3])
    for (let i = count - MESSAGE_TAIL_KEEP; i < count; i++) {
      expect(isRowMaterialized(i, count, wanted)).toBe(true)
    }
    expect(isRowMaterialized(count - MESSAGE_TAIL_KEEP - 1, count, wanted)).toBe(false)
    expect(isRowMaterialized(3, count, wanted)).toBe(true)
  })

  it('before the first publish materializes the initial render tail', () => {
    const count = 100
    expect(isRowMaterialized(count - INITIAL_ACTIVE_TAIL, count, null)).toBe(true)
    expect(isRowMaterialized(count - INITIAL_ACTIVE_TAIL - 1, count, null)).toBe(false)
  })
})

describe('windowMessages', () => {
  it('hands over only the rows in the window and the tail, in order, as the same objects', () => {
    const messages = rows(40)
    const windowed = windowMessages(messages, new Set([6, 5]))
    const kept = [5, 6, ...Array.from({ length: MESSAGE_TAIL_KEEP }, (_, i) => 40 - MESSAGE_TAIL_KEEP + i)]
    expect(windowed.map(message => message.id)).toEqual(kept.map(index => `m${index}`))
    windowed.forEach((message, at) => expect(message).toBe(messages[kept[at]!]))
  })

  it('leaves a system row out like any other', () => {
    const mixed: ThreadMessageLike[] = [
      { id: 's', role: 'system', content: [{ type: 'text', text: 'boundary' }] },
      { id: 'u', role: 'user', content: [{ type: 'text', text: 'hi' }] },
      ...rows(MESSAGE_TAIL_KEEP),
    ]
    const windowed = windowMessages(mixed, new Set())
    expect(windowed.map(message => message.id)).toEqual(rows(MESSAGE_TAIL_KEEP).map(message => message.id))
  })

  it('returns the input array untouched when nothing is left out', () => {
    const messages = rows(MESSAGE_TAIL_KEEP)
    expect(windowMessages(messages, new Set())).toBe(messages)
    const all = rows(40)
    expect(windowMessages(all, new Set(all.map((_, index) => index)))).toBe(all)
  })

  it('hands over every row when a row has no id, or two rows share one', () => {
    const unnamed = [...rows(40)]
    unnamed[3] = { ...unnamed[3]!, id: undefined }
    expect(windowMessages(unnamed, new Set([5]))).toBe(unnamed)
    const twins = [...rows(40)]
    twins[4] = { ...twins[4]!, id: 'm3' }
    expect(windowMessages(twins, new Set([5]))).toBe(twins)
  })
})

describe('conversationRowIds', () => {
  it('lists every id in order, and answers the same list for the same conversation', () => {
    const messages = rows(5)
    const ids = conversationRowIds(messages)
    expect(ids).toEqual(['m0', 'm1', 'm2', 'm3', 'm4'])
    expect(conversationRowIds(messages)).toBe(ids)
  })

  it('is null when rows cannot be told apart by id', () => {
    expect(conversationRowIds([{ role: 'user', content: 'hi' }])).toBeNull()
    expect(conversationRowIds([{ id: '', role: 'user', content: 'hi' }])).toBeNull()
    expect(conversationRowIds([row('a'), row('a')])).toBeNull()
    expect(conversationRowIds([])).toEqual([])
  })
})

describe('nextWantedRows', () => {
  it('drops a row from the list once the window is past the release distance', () => {
    const first = nextWantedRows(null, [1, 2])
    const second = nextWantedRows(first, [200], 0)
    expect([...second]).toEqual([200])
    const ids = windowMessages(rows(400), second).map(message => message.id)
    expect(ids).not.toContain('m1')
    expect(ids).toContain('m200')
  })

  it('returns the held set itself when nothing is new, so no state is set', () => {
    const held = nextWantedRows(null, [1, 2, 3])
    expect(nextWantedRows(held, [2, 3])).toBe(held)
    expect(nextWantedRows(held, [])).toBe(held)
  })
})

describe('nextWantedRows chunks ahead', () => {
  // A 1 000-row history with the virtualizer's window at the bottom; a step
  // moves the window 3 rows (about a 400 px wheel step on 160 px rows).
  const count = 1000
  const width = 16
  const kept = (start: number, pinned?: ReadonlySet<number>) =>
    collectKeptRows({ count, range: { start, end: start + width }, pinned })
  const bottom = count - width
  const sorted = (set: ReadonlySet<number>) => [...set].sort((a, b) => a - b)
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => from + i)
  const expectSuperset = (next: ReadonlySet<number>, held: ReadonlySet<number>) => {
    for (const row of held) expect(next.has(row)).toBe(true)
  }

  it('the first publish takes no chunk, so opening a session stays cheap', () => {
    expect(sorted(nextWantedRows(null, kept(bottom)))).toEqual(kept(bottom))
  })

  it('a first scroll step up materializes a whole chunk above the window', () => {
    const held = nextWantedRows(null, kept(bottom))
    const start = bottom - 3
    const next = nextWantedRows(held, kept(start))
    expectSuperset(next, held)
    expect(sorted(next)).toEqual(range(start - HISTORY_MATERIALIZE_CHUNK, count))
  })

  it('a step down from a jump materializes a whole chunk below the window', () => {
    // After a jump the held run sits mid-history; scrolling down grows it.
    const held = nextWantedRows(null, [...range(400, 400 + width), ...kept(bottom)])
    const next = nextWantedRows(held, [...range(403, 403 + width), ...kept(bottom)])
    expectSuperset(next, held)
    for (const row of range(416, 419 + HISTORY_MATERIALIZE_CHUNK)) expect(next.has(row)).toBe(true)
    expect(next.has(419 + HISTORY_MATERIALIZE_CHUNK)).toBe(false)
    expect(next.has(399)).toBe(false)
  })

  it('a jump to a far row materializes that row and its chunk at once', () => {
    const held = nextWantedRows(null, kept(bottom))
    // A search jump pins its target; the window has not moved yet.
    const next = nextWantedRows(held, kept(bottom, new Set([100])))
    expectSuperset(next, held)
    const half = Math.ceil(HISTORY_MATERIALIZE_CHUNK / 2)
    for (const row of range(100 - half, 101 + half)) expect(next.has(row)).toBe(true)
    expect(next.has(100 - half - 1)).toBe(false)
    expect(next.has(101 + half)).toBe(false)
  })

  it('a new streamed row materializes nothing from history', () => {
    const held = nextWantedRows(null, kept(bottom))
    const grown = collectKeptRows({
      count: count + 1,
      range: { start: bottom + 1, end: bottom + 1 + width },
    })
    expect(sorted(nextWantedRows(held, grown))).toEqual([...kept(bottom), count])
  })

  it('releases a run the window has jumped far from, and keeps the new run', () => {
    const held = nextWantedRows(null, [...range(400, 400 + width), ...kept(bottom)])
    const next = nextWantedRows(held, [...range(100, 100 + width), ...kept(bottom)])
    for (const row of range(400, 400 + width)) expect(next.has(row)).toBe(false)
    for (const row of range(100, 100 + width)) expect(next.has(row)).toBe(true)
  })

  it('keeps a row within the release distance of the window', () => {
    const held = nextWantedRows(null, [...range(400, 400 + width), ...kept(bottom)])
    const start = 400 - HISTORY_RELEASE_DISTANCE + width
    const next = nextWantedRows(held, [...range(start, start + width), ...kept(bottom)], 0)
    for (const row of range(400, 400 + width)) expect(next.has(row)).toBe(true)
  })

  it('holds a bounded set however far a sweep through history goes', () => {
    let held = nextWantedRows(null, kept(bottom))
    let largest = 0
    for (let start = bottom; start >= 0; start -= 3) {
      held = nextWantedRows(held, kept(start))
      largest = Math.max(largest, held.size)
    }
    // The window and the tail, each with the release distance around it.
    expect(largest).toBeLessThanOrEqual(width + MESSAGE_TAIL_KEEP + 3 * HISTORY_RELEASE_DISTANCE)
    expect(held.has(bottom - 300)).toBe(false)
  })

  it('a long scroll far from the tail changes state about once per chunk, releases included', () => {
    let held = nextWantedRows(null, kept(800))
    let changes = 0
    const travel = 700
    for (let step = 1; step <= travel / 3; step++) {
      const next = nextWantedRows(held, kept(800 - step * 3))
      if (next !== held) changes++
      held = next
    }
    // One materialization and about one release per chunk of travel, not one per step.
    expect(changes).toBeLessThanOrEqual(2 * Math.ceil(travel / HISTORY_MATERIALIZE_CHUNK) + 2)
    expect(held.has(800)).toBe(false)
  })

  it('a first scroll into history changes state about once per chunk, not per step', () => {
    let held = nextWantedRows(null, kept(bottom))
    let changes = 0
    for (let step = 1; step <= 40; step++) {
      const next = nextWantedRows(held, kept(bottom - step * 3))
      expectSuperset(next, held)
      if (next !== held) changes++
      held = next
    }
    // 120 rows of travel; without chunks every one of the 40 steps changed it.
    expect(changes).toBeLessThanOrEqual(3)
    expect(held.has(bottom - 120)).toBe(true)
  })
})

describe('virtualizer materialization', () => {
  it('asks for the window, the tail and the pins', () => {
    expect(
      collectKeptRows({
        count: 30,
        range: { start: 2, end: 4 },
        pinned: new Set([9]),
      }),
    ).toEqual([2, 3, 9, ...Array.from({ length: MESSAGE_TAIL_KEEP }, (_, i) => 18 + i)])
  })

  it('renders a kept row assistant-ui does not hold yet as spacer, never as an empty row', () => {
    const count = 30
    const heights = Array.from({ length: count }, () => 100)
    const segments = buildMessageSegments({
      count,
      range: { start: 2, end: 4 },
      heights,
      materialized: index => index !== 3,
    })
    const rendered = segments.flatMap(s => (s.kind === 'row' ? [s.index] : []))
    expect(rendered).toContain(2)
    expect(rendered).not.toContain(3)
    // Scroll height is unchanged: row 3 is inside a spacer.
    const total = segments.reduce(
      (sum, s) => sum + (s.kind === 'spacer' ? s.height : heights[s.index]!),
      0,
    )
    expect(total).toBe(count * 100)
  })
})

describe('structural sharing', () => {
  it('hands back the previous object wherever nothing changed', () => {
    const previous = { a: [1, { b: 'x' }], c: { d: new Date(5) }, e: 'same' }
    const next = { a: [1, { b: 'x' }], c: { d: new Date(5) }, e: 'same' }
    expect(shareStructure(previous, next)).toBe(previous)
  })

  it('rebuilds only the path that changed', () => {
    const previous = { keep: { deep: [1, 2] }, change: { v: 1 } }
    const next = { keep: { deep: [1, 2] }, change: { v: 2 } }
    const shared = shareStructure(previous, next)
    expect(shared).not.toBe(previous)
    expect(shared.keep).toBe(previous.keep)
    expect(shared.change).toEqual({ v: 2 })
  })

  it('treats a dropped or added key as a change', () => {
    const two = { a: 1, b: 2 }
    expect(shareStructure(two, { a: 1 })).not.toBe(two)
    const one = { a: 1 }
    const grown = shareStructure(one, { a: 1, b: undefined })
    expect(grown).not.toBe(one)
    expect(Object.keys(grown)).toEqual(['a', 'b'])
  })

  it('keeps an own __proto__ key as data', () => {
    const next = JSON.parse('{"__proto__": {"x": 1}, "y": 2}') as Record<string, unknown>
    const shared = shareStructure({ y: 3 }, next) as Record<string, unknown>
    expect(Object.getPrototypeOf(shared)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(shared, '__proto__')).toBe(true)
  })

  it('matches rows by id, so a row inserted above does not defeat sharing', () => {
    const previous = [row('a'), row('b')]
    const next = [row('new'), row('a'), row('b')]
    const shared = shareRowsById(previous, next)
    expect(shared[1]).toBe(previous[0])
    expect(shared[2]).toBe(previous[1])
    expect(shareRowsById(previous, [row('a'), row('b')])).toBe(previous)
  })

  it('makes a reconverted transcript reuse every unchanged row', () => {
    const user = (uuid: string, text: string): Message =>
      ({
        type: 'user',
        uuid,
        timestamp: '2026-10-01T00:00:00.000Z',
        message: { role: 'user', content: text },
      }) as Message
    const assistant = (uuid: string, text: string): Message =>
      ({
        type: 'assistant',
        uuid,
        timestamp: '2026-10-01T00:00:01.000Z',
        message: {
          id: `msg-${uuid}`,
          role: 'assistant',
          content: [{ type: 'text', text }],
        },
      }) as Message
    const turn1 = [user('u1', 'first'), assistant('a1', 'one'), user('u2', 'second'), assistant('a2', 'two')]
    const before = convertTranscriptToThreadMessages(turn1).messages
    // A turn boundary: the same messages plus a new turn, converted again.
    const after = convertTranscriptToThreadMessages([
      ...turn1,
      user('u3', 'third'),
      assistant('a3', 'three'),
    ]).messages
    // Conversion alone rebuilds every row ...
    expect(after[0]).not.toBe(before[0])
    expect(after[0]).toEqual(before[0])
    // ... sharing gives the unchanged ones back.
    const shared = shareRowsById(before, after)
    for (let i = 0; i < before.length; i++) expect(shared[i]).toBe(before[i])
    expect(shared).toHaveLength(after.length)
    expect(shared[shared.length - 1]).toBe(after[after.length - 1])
  })
})
