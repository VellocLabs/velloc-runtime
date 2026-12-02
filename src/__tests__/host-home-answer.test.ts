import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeRequest, BrowserBridgeTransport } from '../browser/bridge/protocol/core'
import { forgetHostFactsForTesting, rememberHostFacts } from '../browser/bridge/hostFacts'
import { askHostHome, maskingStepAfterHomeAnswer } from '../browser/worker/hostHomeAnswer'

/** A transport whose one `fs.userHome` request the test answers, or fails, when it chooses. */
function heldTransport() {
  const asked: string[] = []
  let answer!: (response: unknown) => void
  let fail!: (error: unknown) => void
  const transport = {
    request: (request: BrowserBridgeRequest) => {
      const route = request.route as unknown as { capability: string; action: string }
      asked.push(`${route.capability}.${route.action}`)
      return new Promise((resolve, reject) => {
        answer = resolve
        fail = reject
      })
    },
  } as unknown as BrowserBridgeTransport
  return { transport, asked, answer: (r: unknown) => answer(r), fail: (e: unknown) => fail(e) }
}

const A_LONG_WAIT_MS = 60_000

beforeEach(() => {
  forgetHostFactsForTesting()
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  forgetHostFactsForTesting()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('askHostHome', () => {
  it('is `home` with no request when the home was handed over at creation', async () => {
    rememberHostFacts({ home: '/home/u' })
    const { transport, asked } = heldTransport()
    await expect(askHostHome(transport, () => 'id')).resolves.toBe('home')
    expect(asked).toEqual([])
  })

  it('is `unanswered` with no port to ask', async () => {
    await expect(askHostHome(null, () => 'id')).resolves.toBe('unanswered')
  })

  it('an answer a minute late still decides: no home is `none`', async () => {
    const { transport, asked, answer } = heldTransport()
    const settled = vi.fn()
    const pending = askHostHome(transport, () => 'id')
    void pending.then(settled)

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(settled).not.toHaveBeenCalled()
    expect(asked).toEqual(['fs.userHome'])

    answer({ ok: true, result: '' })
    await expect(pending).resolves.toBe('none')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an answer a minute late still decides: a named home is `home`', async () => {
    const { transport, answer } = heldTransport()
    const pending = askHostHome(transport, () => 'id')
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    answer({ ok: true, result: '/home/late' })
    await expect(pending).resolves.toBe('home')
  })

  it('says once that it is still waiting, and that is all the clock does', async () => {
    const { transport } = heldTransport()
    void askHostHome(transport, () => 'id')
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('a request whose port was retired is `unanswered`, never `none`', async () => {
    const rejected = heldTransport()
    const first = askHostHome(rejected.transport, () => 'id')
    rejected.fail(new Error('transport_disposed'))
    await expect(first).resolves.toBe('unanswered')

    const refused = heldTransport()
    const second = askHostHome(refused.transport, () => 'id')
    refused.answer({ ok: false, error: { code: 'transport_disposed', message: 'port replaced' } })
    await expect(second).resolves.toBe('unanswered')
  })

  it('a port replaced while the ask is pending: the ask on the new port decides as a prompt answer would', async () => {
    const retired = heldTransport()
    const first = askHostHome(retired.transport, () => 'id-1')
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    retired.answer({ ok: false, error: { code: 'transport_disposed', message: 'port replaced' } })
    await expect(first).resolves.toBe('unanswered')

    const replacement = heldTransport()
    const second = askHostHome(replacement.transport, () => 'id-2')
    replacement.answer({ ok: true, result: '' })
    await expect(second).resolves.toBe('none')
    expect(replacement.asked).toEqual(['fs.userHome'])
  })
})

describe('maskingStepAfterHomeAnswer', () => {
  it('settles masking off only on the host saying there is no home', () => {
    expect(maskingStepAfterHomeAnswer('none', false)).toBe('settle-off')
    expect(maskingStepAfterHomeAnswer('unanswered', false)).not.toBe('settle-off')
    expect(maskingStepAfterHomeAnswer('home', false)).not.toBe('settle-off')
  })

  it('asks again while masking is unknown and the host named a home or did not answer', () => {
    expect(maskingStepAfterHomeAnswer('unanswered', false)).toBe('ask-again')
    expect(maskingStepAfterHomeAnswer('home', false)).toBe('ask-again')
  })

  it('does nothing more once masking is known', () => {
    expect(maskingStepAfterHomeAnswer('unanswered', true)).toBe('nothing')
    expect(maskingStepAfterHomeAnswer('home', true)).toBe('nothing')
  })
})
