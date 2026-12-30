import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { registerModelShareGate } from '../../browser/modelShare/modelShareGate'
import type { ModelUser } from '../../browser/modelShare/sharer/modelUsers'
import { SET_USERS_PRIMITIVE, followUsersHost, sayModelUsers } from '../../browser/modelShare/usersToHost'
import { makeRig } from '../_helpers/runtimeHubRig'

const MINUTE = 60_000
const NOW = 1_800_000_000_000

/** A host port, and what it was told. */
function port() {
  const told: number[][] = []
  const transport = {
    request: async (request: { payload: { remainingMs: number[] } }) => {
      told.push(request.payload.remainingMs)
      return { ok: true, result: { ok: true } }
    },
  } as unknown as BrowserBridgeTransport
  return { told, transport }
}
const follow = (transport: BrowserBridgeTransport | null, primitives = [SET_USERS_PRIMITIVE]) =>
  followUsersHost({ transport: () => transport, manifest: () => ({ capabilities: [], primitives }), createRequestId: () => 'r' })
const someone = (minutes: number): ModelUser => ({ id: `${minutes}`, until: Date.now() + minutes * MINUTE, shares: [] })

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => {
  sayModelUsers(() => [])
  follow(null)
  vi.useRealTimers()
  __setUiChannelForTest(null)
  vi.doUnmock('../../browser/modelShare/sharer/sharerHalf')
})

it('tells how long each person still counts, and that nobody is left', () => {
  const host = port()
  follow(host.transport)
  const users = [someone(30), someone(4)]
  sayModelUsers(() => users)
  sayModelUsers(() => [])
  sayModelUsers(() => [])
  expect(host.told).toEqual([[], [30 * MINUTE, 4 * MINUTE], []])
})

it('goes on telling while there is somebody, and never more than the host takes', async () => {
  const host = port()
  follow(host.transport)
  let isRunning = true
  const last = NOW + 60 * MINUTE
  // A reply that runs for an hour; then nothing more happens.
  sayModelUsers(() => [{ id: 'a', until: (isRunning ? Date.now() : last) + 30 * MINUTE, shares: [] }].filter(({ until }) => until > Date.now()))
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(host.told.slice(1)).toEqual(Array(13).fill([30 * MINUTE]))
  isRunning = false
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(host.told.slice(-6)).toEqual([[25 * MINUTE], [20 * MINUTE], [15 * MINUTE], [10 * MINUTE], [5 * MINUTE], []])
  sayModelUsers(() => [{ id: 'a', until: Date.now() + 90 * MINUTE, shares: [] }, { id: 'b', until: Date.now(), shares: [] }])
  expect(host.told.at(-1)).toEqual([30 * MINUTE])
})

it('tells a new port at once, also that there is nobody, and the one before nothing more', () => {
  const [first, second] = [port(), port()]
  follow(first.transport)
  sayModelUsers(() => [someone(10)])
  follow(second.transport)
  follow(second.transport)
  sayModelUsers(() => [])
  expect(first.told).toEqual([[], [10 * MINUTE]])
  expect(second.told).toEqual([[10 * MINUTE], []])
  const third = port()
  follow(third.transport)
  expect(third.told).toEqual([[]])
})

it('tells an older host nothing', () => {
  const host = port()
  follow(host.transport, ['appInfo.getDeviceCode'])
  sayModelUsers(() => [someone(10)])
  expect(host.told).toEqual([])
})

it.each([
  ['is turned off', async (gate: ReturnType<typeof registerModelShareGate>) => { await gate.setOn(false) }],
  ['loses its key, as by signing out', async (gate: ReturnType<typeof registerModelShareGate>) => { gate.keyInUse('another') }],
  ['ends with the runtime', async (gate: ReturnType<typeof registerModelShareGate>) => { gate.dispose() }],
])('says that nobody is left when sharing %s', async (_how, stop) => {
  __setUiChannelForTest('beta')
  let starts = 0
  vi.doMock('../../browser/modelShare/sharer/sharerHalf', () => ({
    startSharerHalf: async () => {
      starts += 1
      if (starts > 1) throw new Error('no key')
      return { keyId: 'mine', dispose: async () => undefined, users: () => [someone(30)] }
    },
  }))
  const host = port()
  follow(host.transport)
  const hub = makeRig()
  const gate = registerModelShareGate(hub.registry, hub.broker, {
    readOn: async () => true, writeOn: async () => undefined, context: () => hub.context, runtimeVersion: 't',
  })
  await gate.boot()
  await gate.settled()
  expect(host.told.at(-1)).toEqual([30 * MINUTE])
  await stop(gate)
  await gate.settled()
  expect(host.told.at(-1)).toEqual([])
  gate.dispose()
})
