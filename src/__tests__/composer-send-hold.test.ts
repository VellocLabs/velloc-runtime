/**
 * A composer send made before the session is ready is kept, not timed out:
 * it goes out when the session is ready, however late, and a second send or
 * a cancel drops it.
 */
import { describe, expect, it, vi } from 'vitest'
import { createComposerSendHold } from '../browser/webview/composerSendHold'

describe('the composer send hold', () => {
  it('sends at once when the session is ready', () => {
    const hold = createComposerSendHold()
    hold.setReady(true)
    const send = vi.fn()
    expect(hold.request(send)).toBe('sent')
    expect(send).toHaveBeenCalledTimes(1)
    expect(hold.isWaiting()).toBe(false)
  })

  it('keeps a send made early and sends it when the session is ready, however late', () => {
    vi.useFakeTimers()
    try {
      const hold = createComposerSendHold()
      const send = vi.fn()
      const heard = vi.fn()
      hold.subscribe(heard)

      expect(hold.request(send)).toBe('held')
      expect(hold.isWaiting()).toBe(true)
      expect(heard).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(10 * 60_000)
      expect(send).not.toHaveBeenCalled()
      expect(hold.isWaiting()).toBe(true)

      hold.setReady(true)
      expect(send).toHaveBeenCalledTimes(1)
      expect(hold.isWaiting()).toBe(false)
      expect(heard).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a message from outside the composer waits for the session, and a dropped send does not drop it', async () => {
    const hold = createComposerSendHold()
    let went = false
    void hold.untilReady().then(() => (went = true))
    hold.request(() => {})
    hold.cancel()
    await Promise.resolve()
    expect(went).toBe(false)

    hold.setReady(true)
    await Promise.resolve()
    expect(went).toBe(true)
    await hold.untilReady()
  })

  it('a kept send is not waiting when it runs', () => {
    const hold = createComposerSendHold()
    let waitingAtSend: boolean | undefined
    hold.request(() => {
      waitingAtSend = hold.isWaiting()
    })
    hold.setReady(true)
    expect(waitingAtSend).toBe(false)
  })

  it('a second send drops the kept one and keeps nothing', () => {
    const onCancel = vi.fn()
    const hold = createComposerSendHold({ onCancel })
    const first = vi.fn()
    const second = vi.fn()
    hold.request(first)

    expect(hold.request(second)).toBe('cancelled')
    expect(hold.isWaiting()).toBe(false)
    expect(onCancel).toHaveBeenCalledTimes(1)

    hold.setReady(true)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
  })

  it('cancel drops a kept send, and does nothing when none is kept', () => {
    const onCancel = vi.fn()
    const hold = createComposerSendHold({ onCancel })
    hold.cancel()
    expect(onCancel).not.toHaveBeenCalled()

    const send = vi.fn()
    hold.request(send)
    hold.cancel()
    hold.setReady(true)
    expect(send).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('a session that stops being ready keeps the next send again', () => {
    const hold = createComposerSendHold()
    hold.setReady(true)
    hold.setReady(false)
    const send = vi.fn()
    expect(hold.request(send)).toBe('held')
    hold.setReady(true)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
