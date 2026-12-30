import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { SharedProvidersState } from '../../../browser/modelShare/consumer/sharedProvidersState'
import {
  createSharedProvidersGate,
  sharedProviderRemoved,
  type SharedProvidersGate,
  type SharedProvidersHalf,
} from '../../../browser/modelShare/sharedProvidersGate'
import { waitingInvite } from '../../../browser/modelShare/waitingInvite'
import { resetRuntimeProviders, setRuntimeProviderConfigs } from '../../../models/drivers/runtimeProviders'
import { makeRig } from '../../_helpers/runtimeHubRig'

const ID = 'shared.0a1b2c3d4e5f'
let gate: SharedProvidersGate | null

beforeEach(() => {
  __setUiChannelForTest('beta')
  setRuntimeProviderConfigs({})
})
afterEach(() => {
  gate?.dispose()
  gate = null
  resetRuntimeProviders()
  __setUiChannelForTest(null)
})

const rig = () => {
  const hub = makeRig()
  const state: SharedProvidersState = { providers: [] }
  const half = {
    state: () => state,
    act: vi.fn(async (action: string) => action),
    removed: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
  } satisfies SharedProvidersHalf
  const start = vi.fn(async (_publish: () => void) => half as SharedProvidersHalf)
  gate = createSharedProvidersGate(hub.registry, hub.broker, { start })
  return { hub, half, start, gate }
}

describe('when the consumer\u2019s half runs', () => {
  it('is once the settings hold a shared provider', async () => {
    const { start, gate } = rig()
    await gate.boot()
    expect(start).not.toHaveBeenCalled()
    setRuntimeProviderConfigs({ [ID]: { source: 'shared', displayName: 'Sam' } })
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    await gate.boot()
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('is so on stable too', async () => {
    __setUiChannelForTest('stable')
    const { start, gate } = rig()
    setRuntimeProviderConfigs({ [ID]: { source: 'shared', displayName: 'Sam' } })
    await gate.boot()
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  })

  it('is on the first invite too, and again after a start that failed', async () => {
    const { hub, start } = rig()
    start.mockRejectedValueOnce(new Error('chunk'))
    await hub.client.hello()
    expect(await hub.client.request('sharedProviders.preview', { text: 'x' })).toMatchObject({ ok: false })
    expect(await hub.client.request('sharedProviders.preview', { text: 'x' })).toMatchObject({ ok: true, result: 'preview' })
  })

  it('judges no invite before the settings say which providers there are', async () => {
    resetRuntimeProviders()
    const { hub, half, start } = rig()
    await hub.client.hello()
    const asked = hub.client.request('sharedProviders.preview', { text: 'x' })
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(half.act).not.toHaveBeenCalled()
    setRuntimeProviderConfigs({ [ID]: { source: 'shared', displayName: 'Sam' } })
    expect(await asked).toMatchObject({ ok: true, result: 'preview' })
  })
})

describe('the key in use', () => {
  it('has a half of its own, which starts once the last one is written', async () => {
    const hub = makeRig()
    const steps: string[] = []
    let inUse = 'a'
    let written = (): void => {}
    let during: (() => void) | null = null
    const start = async (): Promise<SharedProvidersHalf> => {
      const keyId = inUse
      steps.push(`start ${keyId}`)
      during?.()
      return {
        keyId,
        state: () => ({ providers: [{ id: keyId }] }) as unknown as SharedProvidersState,
        act: async () => null,
        removed: async () => undefined,
        dispose: () => new Promise(resolve => {
          written = () => {
            steps.push(`written ${keyId}`)
            resolve()
          }
        }),
      }
    }
    const publish = vi.spyOn(hub.broker, 'publish')
    gate = createSharedProvidersGate(hub.registry, hub.broker, { start })
    gate.keyInUse('a')
    expect(steps).toEqual([])
    setRuntimeProviderConfigs({ [ID]: { source: 'shared', displayName: 'Sam' } })
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith('sharedProviders/state', { providers: [{ id: 'a' }] }, { type: 'state' }))
    gate.keyInUse('a')
    inUse = 'b'
    during = () => {
      during = null
      inUse = 'c'
      gate!.keyInUse('c')
    }
    gate.keyInUse('b')
    expect(publish).toHaveBeenLastCalledWith('sharedProviders/state', { providers: [] }, { type: 'state' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(steps).toEqual(['start a'])
    written()
    await vi.waitFor(() => expect(steps).toEqual(['start a', 'written a', 'start b']))
    await new Promise(resolve => setTimeout(resolve, 0))
    written()
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith('sharedProviders/state', { providers: [{ id: 'c' }] }, { type: 'state' }))
    expect(steps).toEqual(['start a', 'written a', 'start b', 'written b', 'start c'])
  })
})

describe('an invite link that was opened', () => {
  it('is said to wait without its code, and given once, on every channel and with nothing loaded', async () => {
    __setUiChannelForTest('stable')
    const { hub, start } = rig()
    const publish = vi.spyOn(hub.broker, 'publish')
    waitingInvite.put('vshare1.secret0')
    const { id } = waitingInvite
    expect(publish).toHaveBeenLastCalledWith('sharedProviders/invite', { waiting: id }, { type: 'state' })
    await hub.client.hello()
    expect(await hub.client.request('sharedProviders.takeInvite', { id: 'another' })).toMatchObject({ ok: true, result: {} })
    expect(await hub.client.request('sharedProviders.takeInvite', { id })).toMatchObject({ ok: true, result: { code: 'vshare1.secret0', fromClipboard: false } })
    expect(await hub.client.request('sharedProviders.takeInvite', { id })).toMatchObject({ ok: true, result: {} })
    expect(publish).toHaveBeenLastCalledWith('sharedProviders/invite', { waiting: null }, { type: 'state' })
    expect(start).not.toHaveBeenCalled()
  })

  it('is not for a remote client', async () => {
    const { hub } = rig()
    waitingInvite.put('vshare1.secret0')
    await hub.client.hello({ scopeCeiling: 'manager' })
    expect(await hub.client.request('sharedProviders.takeInvite', { id: waitingInvite.id })).toMatchObject({ ok: false, error: { code: 'forbidden_scope' } })
  })
})

describe('what a client may ask', () => {
  it('needs the full scope and a payload of texts and yes-or-no values', async () => {
    const { hub, half } = rig()
    for (const action of ['preview', 'add', 'check', 'replaceInvite', 'startOver', 'takeInvite']) {
      const { spec } = hub.registry.resolve('sharedProviders', action)!
      expect(spec.scope, action).toBe('full')
      const conn = {} as never
      expect([{ text: 'a', riskAccepted: true }, { text: 5 }, { text: {} }, null, { text: 'a'.repeat(70_000) }].map(payload => spec.guard!(payload, conn, conn)))
        .toEqual([true, false, false, false, false])
    }
    await hub.client.hello({ scopeCeiling: 'manager' })
    expect(await hub.client.request('sharedProviders.add', { text: 'x' })).toMatchObject({ ok: false, error: { code: 'forbidden_scope' } })
    expect(half.act).not.toHaveBeenCalled()
  })
})

it('hands the half a provider that was removed, and no other', async () => {
  const { half } = rig()
  sharedProviderRemoved('acme')
  sharedProviderRemoved(ID)
  await vi.waitFor(() => expect(half.removed).toHaveBeenCalledWith(ID))
  expect(half.removed).toHaveBeenCalledTimes(1)
})
