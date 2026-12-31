import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { registerModelShareGate } from '../../browser/modelShare/modelShareGate'
import { SET_SERVING_PRIMITIVE, followServingHost, sayServing } from '../../browser/modelShare/servingToHost'
import type { SharerView } from '../../browser/modelShare/sharer/sharerView'
import { makeRig } from '../_helpers/runtimeHubRig'

/** A host port, and what it was told. */
function port(answer: () => unknown = () => ({ ok: true, result: { ok: true } })) {
  const told: boolean[] = []
  const transport = {
    request: async (request: { payload: { serving: boolean } }) => {
      told.push(request.payload.serving)
      return answer()
    },
  } as unknown as BrowserBridgeTransport
  return { told, transport }
}
const follow = (transport: BrowserBridgeTransport | null, primitives = [SET_SERVING_PRIMITIVE]) =>
  followServingHost({ transport: () => transport, manifest: () => ({ capabilities: [], primitives }), createRequestId: () => 'r' })

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  vi.useRealTimers()
  sayServing(() => null)
  follow(null)
  __setUiChannelForTest(null)
  vi.doUnmock('../../browser/modelShare/sharer/sharerHalf')
})

it('tells each change once, and each new port what holds', () => {
  const [first, second] = [port(), port()]
  follow(first.transport)
  for (const serving of [true, true, false, false, true]) sayServing(() => serving)
  expect(first.told).toEqual([true, false, true])
  follow(second.transport)
  follow(second.transport)
  expect(second.told).toEqual([true])
  sayServing(() => false)
  expect(first.told).toHaveLength(3)
  expect(second.told).toEqual([true, false])
})

it('says nothing while it is not known, so that the host keeps what it was told before', () => {
  const host = port()
  follow(host.transport)
  sayServing(() => null)
  expect(host.told).toEqual([])
  sayServing(() => true)
  sayServing(() => null)
  expect(host.told).toEqual([true])
})

it('says it again by itself after the host did not take it', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let isBroken = true
  const host = port(() => {
    if (isBroken) throw new Error('gone')
    return { ok: true, result: { ok: true } }
  })
  follow(host.transport)
  sayServing(() => true)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(host.told).toEqual([true, true])
  isBroken = false
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.told).toEqual([true, true, true])
})

it('tells an older host nothing', () => {
  const host = port()
  follow(host.transport, ['appInfo.setSharedModelUsers'])
  sayServing(() => true)
  expect(host.told).toEqual([])
})

/** The runtime's gate over a half with these shares; nobody is connected to any of them. */
function sharing(shares: object[], started: Promise<void> = Promise.resolve()) {
  const current = { shares }
  let changed = (): void => {}
  vi.doMock('../../browser/modelShare/sharer/sharerHalf', () => ({
    startSharerHalf: async (_context: unknown, deps: { onView(): void }) => {
      await started
      changed = deps.onView
      return { keyId: 'mine', dispose: async () => undefined, view: () => ({ relay: 'offline', shares: current.shares }) as unknown as SharerView }
    },
  }))
  const hub = makeRig()
  const gate = registerModelShareGate(hub.registry, hub.broker, {
    readOn: async () => true, writeOn: async () => undefined, context: () => hub.context, runtimeVersion: 't',
  })
  return { gate, change: (next: object[]) => { current.shares = next; changed() } }
}
const WORKING = { id: 'a', label: 'A', paused: false, ended: false, limitReached: false }

it('serves with nobody connected, for as long as one share is neither paused nor over', async () => {
  const host = port()
  follow(host.transport)
  const { gate, change } = sharing([WORKING])
  await gate.boot()
  await gate.settled()
  expect(host.told).toEqual([true])
  expect(gate.state().staysRunning).toBe(true)
  change([{ ...WORKING, paused: true }, WORKING])
  // Its last reply may still run.
  change([{ ...WORKING, limitReached: true }])
  expect(host.told).toEqual([true])
  for (const stopped of [[{ ...WORKING, paused: true }], [{ ...WORKING, ended: true }], []]) {
    change(stopped)
    expect(host.told.at(-1)).toBe(false)
    // Something shared again keeps the app up again.
    expect(gate.state().staysRunning).toBe(true)
    change([WORKING])
    expect(host.told.at(-1)).toBe(true)
  }
  // An older client goes by its background setting.
  follow(host.transport, [])
  expect(gate.state()).not.toHaveProperty('staysRunning')
  follow(host.transport)
  await gate.setOn(false)
  await gate.settled()
  expect(host.told.at(-1)).toBe(false)
  gate.dispose()
})

it('a runtime that takes the place of another one says nothing until its half has started, nor when it ends', async () => {
  const host = port()
  follow(host.transport)
  let start = (): void => {}
  const { gate } = sharing([WORKING], new Promise<void>(resolve => { start = resolve }))
  expect(gate.serving()).toBeNull()
  const booted = gate.boot()
  await vi.waitFor(() => expect(gate.status().phase).toBe('starting'))
  expect(host.told).toEqual([])
  start()
  await booted
  await vi.waitFor(() => expect(host.told).toEqual([true]))
  gate.dispose()
  expect(gate.serving()).toBeNull()
  expect(host.told).toEqual([true])
})
