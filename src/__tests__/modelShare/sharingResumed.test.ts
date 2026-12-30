import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import { createModelShareGate, registerModelShareGate, type ModelShareGateDeps, type ModelShareHalf } from '../../browser/modelShare/modelShareGate'
import { afterAppStart } from '../../browser/modelShare/sharer/afterAppStart'
import type { RelayLinkState } from '../../browser/modelShare/sharer/relayLink'
import { bringBackUsed, shareFilesOver, startSharerHalf } from '../../browser/modelShare/sharer/sharerHalf'
import type { ShareRules, ShareState } from '../../browser/modelShare/sharer/shareState'
import type { RuntimeContext } from '../../browser/runtimeHub/types'
import type { SocketSurface } from '../../browser/runtimeTransport'
import { makeRig } from '../_helpers/runtimeHubRig'
import { memoryDeviceKeys } from '../deviceKey/memoryKeys'
import { NOW, credential, deviceKeyText, freshState, mint, shared, sourceOf } from './sharer/fixtures'
import { share, view } from './ui/rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => __setUiChannelForTest(null))

const SHARES = [share({ id: 'a', label: 'Team A' }), share({ id: 'b', label: 'Sam' }), share({ id: 'c', label: 'Other', paused: true })]

const rig = ({ isAppStart, bringBack, readOn = async () => true }: Partial<Pick<ModelShareGateDeps, 'isAppStart' | 'bringBack' | 'readOn'>> = {}) => {
  let relay: RelayLinkState = 'online'
  let changed = (): void => {}
  const half = { keyId: 'k', dispose: vi.fn(async (_isRetiring?: boolean) => undefined), view: () => view({ relay, shares: SHARES }) } satisfies ModelShareHalf
  const deps = {
    readOn,
    writeOn: vi.fn(async (_on: boolean) => undefined),
    isAppStart: vi.fn(isAppStart ?? (async () => true)),
    bringBack: vi.fn<NonNullable<ModelShareGateDeps['bringBack']>>(bringBack ?? (async () => ({ keyId: 'k', back: ['a', 'b'] }))),
    start: vi.fn<ModelShareGateDeps['start']>(async tell => { changed = tell; return half }),
    onState: vi.fn(),
    startDecided: vi.fn(),
  }
  return { gate: createModelShareGate(deps), deps, half, reach: (next: RelayLinkState) => { relay = next; changed() } }
}

describe('sharing after a start of the app', () => {
  it('comes back with the shares that were in use, whose names one window gets', async () => {
    const { gate, deps } = rig()
    await gate.boot()
    expect(gate.state()).toMatchObject({ on: true, phase: 'running', resumed: ['Team A', 'Sam'] })
    deps.onState.mockClear()
    expect([gate.takeResumed(), gate.takeResumed()]).toEqual([{ resumed: ['Team A', 'Sam'] }, { resumed: [] }])
    expect(deps.onState, 'the other windows are told').toHaveBeenCalledTimes(1)
    expect(gate.state()).toMatchObject({ phase: 'running', resumed: [] })
    expect(deps.writeOn).not.toHaveBeenCalled()
  })

  it('is off when none was in use, also for the next start, and a person turns all of it on', async () => {
    const { gate, deps } = rig({ bringBack: async () => ({ keyId: 'k', back: null }) })
    await gate.boot()
    expect(gate.state()).toMatchObject({ on: false, phase: 'off', resumed: [], sharing: null })
    await vi.waitFor(() => expect(deps.writeOn.mock.calls).toEqual([[false]]))
    expect(deps.start).not.toHaveBeenCalled()
    await gate.setOn(true)
    await gate.settled()
    expect(gate.state()).toMatchObject({ on: true, phase: 'running', resumed: [] })
    expect(deps.bringBack).toHaveBeenCalledTimes(1)
  })

  it('goes on with everything in a runtime that took the place of another', async () => {
    const { gate, deps } = rig({ isAppStart: async () => false })
    await gate.boot()
    expect(gate.state()).toMatchObject({ on: true, phase: 'running', resumed: [] })
    expect(deps.bringBack).not.toHaveBeenCalled()
  })

  it('waits until it is known how the runtime started, unless a person turns it on', async () => {
    const never = new Promise<boolean>(() => {})
    const { gate, deps } = rig({ isAppStart: () => never })
    void gate.boot()
    await vi.waitFor(() => expect(deps.isAppStart).toHaveBeenCalled())
    gate.keyInUse('k')
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    expect(deps.start).not.toHaveBeenCalled()
    await gate.setOn(true)
    await gate.settled()
    expect(gate.status().phase).toBe('running')
    expect(deps.bringBack).not.toHaveBeenCalled()
  })

  it('does not ask how the runtime started with sharing off', async () => {
    const { gate, deps } = rig({ readOn: async () => false })
    await gate.boot()
    expect(deps.isAppStart).not.toHaveBeenCalled()
    expect(deps.startDecided).toHaveBeenCalledTimes(1)
  })

  it('decides once, though the key in use is told meanwhile or the start fails', async () => {
    const { gate, deps } = rig()
    deps.start.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'key_locked' }))
    deps.bringBack.mockImplementationOnce(async () => { gate.keyInUse('k'); return { keyId: 'k', back: ['b'] } })
    await gate.boot()
    await gate.settled()
    if (gate.status().phase === 'failed') gate.keyInUse('k')
    await gate.settled()
    expect(gate.state()).toMatchObject({ phase: 'running', resumed: ['Sam'] })
    expect(deps.bringBack).toHaveBeenCalledTimes(1)
  })

  it('decides again for another key', async () => {
    const { gate, deps } = rig()
    deps.bringBack.mockImplementationOnce(async () => { gate.keyInUse('k'); return { keyId: 'old', back: null } })
    await gate.boot()
    await vi.waitFor(() => expect(gate.status()).toEqual({ on: true, phase: 'running' }))
    expect(deps.bringBack).toHaveBeenCalledTimes(2)
    expect(deps.writeOn).not.toHaveBeenCalled()
  })

  it('leaves the decision to the next runtime while the key cannot be used', async () => {
    const { gate, deps } = rig()
    deps.bringBack.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'key_locked' }))
    await gate.boot()
    expect([gate.status().phase, deps.startDecided.mock.calls.length]).toEqual(['failed', 0])
    gate.keyInUse('k')
    await gate.settled()
    expect([gate.state().resumed.length, deps.startDecided.mock.calls.length]).toEqual([2, 1])
  })

  it('leaves it to a person who sets the switch meanwhile, also while that is being saved', async () => {
    let tellStart = (_is: boolean): void => {}
    const asked = rig({ isAppStart: () => new Promise(resolve => { tellStart = resolve }) })
    let save = (): void => {}
    asked.deps.writeOn.mockImplementationOnce(() => new Promise(resolve => { save = () => resolve(undefined) }))
    const booted = asked.gate.boot()
    await vi.waitFor(() => expect(asked.deps.isAppStart).toHaveBeenCalled())
    const set = asked.gate.setOn(true)
    tellStart(true)
    await vi.waitFor(() => expect(asked.deps.writeOn).toHaveBeenCalled())
    save()
    await Promise.all([set, booted])
    await asked.gate.settled()
    expect(asked.gate.status()).toEqual({ on: true, phase: 'running' })
    expect(asked.deps.writeOn.mock.calls).toEqual([[true]])
    expect(asked.deps.bringBack).not.toHaveBeenCalled()

    let isOpen = (): boolean => true
    let answer = (): void => {}
    const reading = rig({ bringBack: open => new Promise(resolve => { isOpen = open; answer = () => resolve({ keyId: 'k', back: null }) }) })
    const second = reading.gate.boot()
    await vi.waitFor(() => expect(reading.deps.bringBack).toHaveBeenCalled())
    expect(isOpen()).toBe(true)
    const on = reading.gate.setOn(true)
    expect(isOpen()).toBe(false)
    answer()
    await Promise.all([second, on])
    await reading.gate.settled()
    expect(reading.gate.state()).toMatchObject({ on: true, phase: 'running', resumed: [] })
  })

  it('starts nothing while a person turns it off, and decides after all when that cannot be saved', async () => {
    const off = rig()
    off.deps.bringBack.mockImplementationOnce(async () => { void off.gate.setOn(false); return { keyId: 'k', back: ['a'] } })
    await off.gate.boot()
    await off.gate.settled()
    expect(off.gate.status()).toEqual({ on: false, phase: 'off' })
    expect(off.deps.start).not.toHaveBeenCalled()

    const failing = rig()
    failing.deps.writeOn.mockRejectedValueOnce(new Error('disk full'))
    let refused: Promise<unknown> | undefined
    failing.deps.bringBack.mockImplementationOnce(async () => {
      refused = expect(failing.gate.setOn(false)).rejects.toThrow('disk full')
      return { keyId: 'k', back: [] }
    })
    await failing.gate.boot()
    await refused
    expect(failing.deps.bringBack).toHaveBeenCalledTimes(2)
    expect(failing.gate.state()).toMatchObject({ on: true, phase: 'running', resumed: ['Team A', 'Sam'] })
  })

  it('names only what people can reach', async () => {
    const { gate, reach } = rig({ bringBack: async () => ({ keyId: 'k', back: ['b', 'c'] }) })
    await gate.boot()
    reach('unreachable')
    expect([gate.state().resumed, gate.takeResumed()]).toEqual([[], { resumed: [] }])
    reach('online')
    expect(gate.state().resumed).toEqual(['Sam'])
  })

  it('says nothing any more once a person set the switch or the half ended', async () => {
    const switched = rig().gate
    await switched.boot()
    await switched.setOn(true)
    expect(switched.state()).toMatchObject({ phase: 'running', resumed: [] })
    const rekeyed = rig().gate
    await rekeyed.boot()
    rekeyed.keyInUse('another')
    expect(rekeyed.state().resumed).toEqual([])
  })

  it('tells a half that ends whether one with the same shares follows', async () => {
    const { gate, deps, half } = rig()
    await gate.boot()
    await gate.setOn(false)
    await gate.setOn(true)
    await gate.settled()
    // The key cannot be used any more.
    deps.start.mock.calls.at(-1)![1]()
    await gate.settled()
    gate.dispose()
    expect(half.dispose.mock.calls).toEqual([[false], [true], [true]])

    let started = (): void => {}
    const late = rig()
    late.deps.start.mockImplementationOnce(() => new Promise(resolve => { started = () => resolve(late.half) }))
    const booted = late.gate.boot()
    await vi.waitFor(() => expect(late.deps.start).toHaveBeenCalled())
    late.gate.dispose()
    started()
    await booted
    expect(late.half.dispose.mock.calls).toEqual([[true]])
  })

  it('is asked for by this person\u2019s own desktop only', async () => {
    const hub = makeRig()
    registerModelShareGate(hub.registry, hub.broker, {
      readOn: async () => false, writeOn: async () => undefined, context: () => hub.context, runtimeVersion: 't',
    })
    expect(hub.registry.resolve('modelSharing', 'takeResumed')!.spec.scope).toBe('full')
    await hub.client.hello()
    expect(await hub.client.request('modelSharing.takeResumed', {})).toMatchObject({ ok: true, result: { resumed: [] } })
  })
})

describe('which shares come back', () => {
  const three = async (rules: Partial<ShareRules>[] = []) => {
    const a = shared(await freshState())
    const b = shared(a.state)
    const c = shared(b.state)
    const invites = c.state.invites.map((invite, i) => ({ ...invite, rules: { ...invite.rules!, ...rules[i] } }))
    return { state: { ...c.state, invites } as ShareState, ids: [a, b, c].map(({ value }) => value.id) as [string, string, string] }
  }
  const pausedIn = (state: ShareState) => state.invites.map(({ rules }) => rules!.paused)

  it('are those in use; every other one is paused, and nothing else of it changes', async () => {
    const { state, ids: [a, b] } = await three()
    const after = afterAppStart({ ...state, inUse: [a, b] }, NOW * 1000)
    expect(after.back).toEqual([a, b])
    expect(pausedIn(after.state)).toEqual([false, false, true])
    const unpaused = after.state.invites.map(invite => ({ ...invite, rules: { ...invite.rules!, paused: false } }))
    expect({ ...after.state, invites: unpaused }).toEqual({ ...state, inUse: [a, b] })
    expect(afterAppStart(after.state, NOW * 1000), 'the same once more').toEqual(after)
  })

  it('are none, with all of them as they were, when none was in use', async () => {
    const { state } = await three([{}, { paused: true }])
    expect(afterAppStart({ ...state, inUse: [mint(16)] }, NOW * 1000)).toEqual({ state, back: null })
  })

  it('are not those a person paused, ended or deleted', async () => {
    const { state, ids } = await three([{ paused: true }])
    const invites = [state.invites[0]!, { ...state.invites[1]!, sharingEnds: NOW - 1 }, { ...state.invites[2]!, cancelled: true }]
    expect(afterAppStart({ ...state, invites, inUse: ids }, NOW * 1000)).toEqual({ state: { ...state, invites }, back: null })
  })

  it('leave sharing on where there is none', async () => {
    const state = await freshState()
    expect(afterAppStart(state, NOW * 1000)).toEqual({ state, back: [] })
  })
})

describe('the record of what is in use', () => {
  const keys = memoryDeviceKeys()
  const disk = new Map<string, Uint8Array>()
  const request = async (route: { action: string }, payload: unknown) => {
    const { path, content } = payload as { path: string; content?: Uint8Array }
    if (route.action === 'writeFile') disk.set(path, content!)
    return { ok: true as const, result: route.action === 'exists' ? disk.has(path) : route.action === 'readFile' ? disk.get(path) : null }
  }
  const context = () => ({ homeDir: 'C:\\Users\\ada', host: { request } }) as unknown as RuntimeContext
  const socket = { readyState: 0, bufferedAmount: 0, binaryType: 'blob', send() {}, close() {}, addEventListener() {}, removeEventListener() {} }
  const start = () => startSharerHalf(context, {
    runtimeVersion: 't', keys, models: sourceOf(), relay: { base: 'ws://localhost:1', createSocket: () => socket as unknown as SocketSurface },
  })
  const files = async () => shareFilesOver(context)((await keys.obtain()).fingerprint)
  const kept = async (): Promise<ShareState> => JSON.parse(new TextDecoder().decode((await (await files()).read())!)) as ShareState
  /** One share, used that long ago. */
  const write = async (secondsAgo: number, isInUse: boolean): Promise<string> => {
    const { state, value } = shared(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint }))
    const lastUsedAt = Math.floor(Date.now() / 1000) - secondsAgo
    const credentials = [credential(value.id, { deviceKey: deviceKeyText(1), knock: mint(16), lastUsedAt })]
    await (await files()).write(new TextEncoder().encode(JSON.stringify({ ...state, inUse: isInUse ? [value.id] : [], credentials })))
    return value.id
  }

  it('is on disk while somebody uses them, without waiting for the end', async () => {
    const id = await write(20 * 60, false)
    const half = await start()
    await vi.waitFor(async () => expect((await kept()).inUse).toEqual([id]))
    await half.dispose(true)
    expect((await kept()).inUse, 'another runtime goes on').toEqual([id])
    await (await start()).dispose()
    expect((await kept()).inUse, 'turned off, or another key in use').toEqual([])
  })

  it('is emptied when the last use is over', async () => {
    await write(3 * 24 * 3600, true)
    const half = await start()
    await vi.waitFor(async () => expect((await kept()).inUse).toEqual([]))
    await half.dispose()
  })

  it('decides one start, however long the app was closed', async () => {
    const id = await write(3 * 24 * 3600, true)
    const { fingerprint } = await keys.obtain()
    expect(await bringBackUsed(context, () => true, keys)).toEqual({ keyId: fingerprint, back: [id] })
    const half = await start()
    await vi.waitFor(async () => expect((await kept()).inUse).toEqual([]))
    await half.dispose(true)
    expect(await bringBackUsed(context, () => true, keys)).toEqual({ keyId: fingerprint, back: null })
    expect((await kept()).invites.map(({ rules }) => rules!.paused)).toEqual([false])
  })

  it('is left alone when a person decided meanwhile', async () => {
    const id = await write(60, true)
    expect(await bringBackUsed(context, () => false, keys)).toMatchObject({ back: [] })
    expect((await kept()).inUse).toEqual([id])
  })
})
