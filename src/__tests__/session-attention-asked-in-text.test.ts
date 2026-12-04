/**
 * `withAskedInText`: sidebar rows of sessions with a pending "ended with a
 * question" event carry `askedInText` (F-17).
 */
import { describe, expect, it } from 'vitest'

import { withAskedInText, type AttentionEvent } from '../browser/webview/sessionAttention'

const event = (sessionId: string, kind: AttentionEvent['kind']): AttentionEvent => ({
  id: `${sessionId}:${kind}`,
  sessionId,
  kind,
  title: sessionId,
  createdAt: 1,
})

describe('withAskedInText', () => {
  const items = [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }]

  it('marks only sessions with an ended_with_question event', () => {
    const out = withAskedInText(items, [event('a', 'ended_with_question'), event('b', 'needs_input')])
    expect(out.map(i => i.askedInText)).toEqual([true, undefined, undefined])
    expect(out[1]).toBe(items[1])
  })

  it('returns the same array when nothing is marked', () => {
    expect(withAskedInText(items, [event('b', 'needs_input')])).toBe(items)
    expect(withAskedInText(items, [])).toBe(items)
  })
})
