import { afterEach, expect, it, vi } from 'vitest'

import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { followKeyInUse, onKeyInUse } from '../../browser/deviceKey/keyInUse'

const MANIFEST = { capabilities: ['deviceKey'], primitives: ['deviceKey.get'] } as never
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

/** A host port whose slot in use is as `answer` says. */
function port(answer: object | null) {
  const at = { answer }
  let handler: ((event: unknown) => void) | undefined
  const transport = {
    request: async () => (at.answer ? { ok: true, result: { slot: 'default', inUse: true, ...at.answer } } : { ok: false, error: { code: 'X', message: 'x' } }),
    subscribeEvents(next: (event: unknown) => void) {
      handler = next
      return () => { handler = undefined }
    },
  } as unknown as BrowserBridgeTransport
  return {
    at,
    transport,
    followed: () => handler !== undefined,
    say: (payload: object, action = 'onChanged') => handler?.({ route: { namespace: 'nexus', capability: 'deviceKey', action }, payload }),
  }
}
const follow = (transport: BrowserBridgeTransport | null, manifest: never | null = MANIFEST) =>
  followKeyInUse({ transport: () => transport, manifest: () => manifest, createRequestId: () => 'r' })

const told: (string | null)[] = []
const stop = onKeyInUse(keyId => told.push(keyId))
afterEach(() => {
  follow(null)
  told.length = 0
})

it('tells the key of each port once, and every change', async () => {
  const first = port({ state: 'locked', keyId: 'a' })
  follow(first.transport, null)
  expect(first.followed()).toBe(false)
  follow(first.transport)
  follow(first.transport)
  await settled()
  expect(told).toEqual(['a'])
  first.say({ slot: 'x', keyId: 'b' })
  first.say({ slot: 'default' })
  first.say({ keyId: 'c' }, 'another')
  expect(told).toEqual(['a', 'b', null])
  const next = port({ state: 'none' })
  follow(next.transport)
  expect(first.followed()).toBe(false)
  await settled()
  expect(told).toEqual(['a', 'b', null, null])
})

it('asks again when the host did not answer, while its port is there', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const [first, gone] = [port(null), port(null)]
    follow(gone.transport)
    await vi.advanceTimersByTimeAsync(0)
    follow(first.transport)
    await vi.advanceTimersByTimeAsync(500)
    gone.at.answer = { state: 'ready', keyId: 'old' }
    first.at.answer = { state: 'ready', keyId: 'a' }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(told).toEqual(['a'])
  } finally {
    vi.useRealTimers()
  }
})

it('tells nothing a host does not know, or that is gone', async () => {
  for (const answer of [null, { state: 'unreadable' }]) {
    follow(port(answer).transport)
    await settled()
  }
  follow(port({ state: 'ready', keyId: 'a' }).transport)
  follow(null)
  await settled()
  expect(told).toEqual([])
  stop()
})
