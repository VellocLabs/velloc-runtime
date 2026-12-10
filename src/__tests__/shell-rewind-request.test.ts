import { describe, expect, it, vi } from 'vitest'

import { createShellHandleRewindFromMessage } from '../browser/webview/shellSessionRequests'

/** Rewind and Edit both replace the source; only Edit moves the cut prompt to the draft (F-22). */
describe('rewind request', () => {
  const setup = () => {
    const request = vi.fn()
    const pending = { current: new Map<string, string>() }
    const handle = createShellHandleRewindFromMessage(pending, { current: { request } as never })
    return { request, pending, handle }
  }

  it('a rewind keeps the cut prompt', () => {
    const { request, pending, handle } = setup()
    handle('s1', 'u1')
    const [, payload] = request.mock.calls[0]
    expect(payload).toMatchObject({ fromSessionId: 's1', cutUuid: 'u1', replacesSource: true })
    expect(payload).not.toHaveProperty('moveCutMessageToDraft')
    expect(pending.current.get(payload.requestId)).toBe('s1')
  })

  it('an edit moves the cut prompt into the copy\'s composer', () => {
    const { request, handle } = setup()
    handle('s1', 'u1', true)
    expect(request).toHaveBeenCalledWith('session.fork', expect.objectContaining({
      cutUuid: 'u1',
      replacesSource: true,
      moveCutMessageToDraft: true,
    }))
  })
})
