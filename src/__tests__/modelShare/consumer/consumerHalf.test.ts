import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import { startConsumerHalf } from '../../../browser/modelShare/consumer/consumerHalf'
import { createDeviceKeys, memoryDeviceKeyRecords } from '../../../browser/modelShare/consumer/deviceKeys'
import type { AddOutcome } from '../../../browser/modelShare/consumer/sharedProvidersState'
import type { SharedProvidersHalf } from '../../../browser/modelShare/sharedProvidersGate'
import { setPaused } from '../../../browser/modelShare/sharer/people'
import { getProviderDefinition } from '../../../config/nexusModelConfig/providers'
import { withModelProviders } from '../../../models/drivers/driverTransport'
import { resetProviderUsage, cachedUsage } from '../../../models/drivers/providerUsageService'
import {
  configureRuntimeProviders,
  resetRuntimeProviders,
  runtimeProviderCatalogRows,
  runtimeProviderConfigs,
  setRuntimeProviderConfigs,
} from '../../../models/drivers/runtimeProviders'
import { classifyEndpoint } from '../../../models/endpoints/endpointTrust'
import { runtimePeerInstances } from '../../../mods/provider/nouns/providerPeersNoun'
import { normalizeSettings } from '../../../settings/settingsNormalize'
import { resolveProviderTrust } from '../../../settings/providerTrust'
import { until } from '../channel/harness'
import { memoryFiles, textDelta, usageDelta, type MemoryFiles } from '../sharer/fixtures'
import { MODEL_ROW, RELAY_BASE, sharerRig, type SharerRig } from './rig'

let sharer: SharerRig
let half: SharedProvidersHalf
let files: MemoryFiles
const keys = createDeviceKeys(memoryDeviceKeyRecords())
const publish = vi.fn()

const start = () =>
  startConsumerHalf(() => ({}) as never, {
    relay: { base: RELAY_BASE, createSocket: url => sharer.relay.createSocket(url) },
    publish,
    files,
    sharerFiles: { read: async () => null },
    keys,
    now: () => sharer.clock.ms,
  })
const add = async (): Promise<string> => {
  const added = (await half.act('add', { text: (await sharer.invite()).link })) as AddOutcome
  if (!added.ok) throw new Error(added.refusal)
  return added.id
}
const row = (id: string) => runtimeProviderCatalogRows().find(provider => provider.id === id)

beforeEach(async () => {
  sharer = await sharerRig()
  files = memoryFiles()
  configureRuntimeProviders({
    writeProviderConfig: async (id, config) => setRuntimeProviderConfigs({ ...runtimeProviderConfigs(), [id]: config }),
    readCache: async () => undefined,
    writeCache: async () => { throw new Error('a shared listing is not cached') },
  })
  setRuntimeProviderConfigs({})
  half = await start()
})
afterEach(async () => {
  half.dispose()
  await sharer.dispose()
  resetRuntimeProviders()
  resetProviderUsage()
  configureRuntimeProviders(undefined)
})

describe('a shared provider in the runtime', () => {
  it('is in the model lists with the sharer\u2019s models, under their name', async () => {
    const id = await add()
    expect(row(id)).toMatchObject({ label: 'Sam', shared: { sharerName: 'Sam' }, models: [{ id: MODEL_ROW }] })
    expect(half.state()).toMatchObject({ providers: [{ id, sharerName: 'Sam', status: 'online', models: [{ displayName: 'Acme Large' }] }] })
    expect(JSON.stringify(half.state())).not.toMatch(/knock|room|credential|redeemCode/)
  })

  it('takes a name with the invite, and keeps that tools may run unasked', async () => {
    const added = (await half.act('add', { text: (await sharer.invite()).link, displayName: 'My friend' })) as AddOutcome & { ok: true }
    expect(row(added.id)).toMatchObject({ label: 'My friend' })
    expect(half.state()).toMatchObject({ providers: [{ autoRunAccepted: false }] })
    await half.act('acceptAutoRun', { id: added.id })
    expect(half.state()).toMatchObject({ providers: [{ autoRunAccepted: true }] })
    half.dispose()
    half = await start()
    expect(half.state()).toMatchObject({ providers: [{ autoRunAccepted: true }] })
  })

  it('says of a model whether its highest thinking tiers were left out', async () => {
    const id = await add()
    const offered = half.state().providers[0]!.models[0]!
    expect(row(id)!.models[0]!.effortCapped ?? false).toBe(offered.effortCapped)
    expect(offered.effortCapped).toBe(true)
  })

  it('follows a name the person gives it', async () => {
    const id = await add()
    setRuntimeProviderConfigs({ [id]: { source: 'shared', displayName: 'My friend' } })
    expect(row(id)).toMatchObject({ label: 'My friend', shared: { sharerName: 'Sam' } })
  })

  it('serves a request through the model path every provider uses', async () => {
    const id = await add()
    const inner = { request: async () => { throw new Error('nothing may reach the host') } } as unknown as BrowserBridgeTransport
    const via = withModelProviders(inner)
    const ask = async (action: string, payload: object) => {
      const answer = (await via.request({ route: { capability: 'model', action }, payload } as never)) as { ok: boolean; result?: unknown }
      expect(answer.ok).toBe(true)
      return answer.result
    }
    const { streamId } = (await ask('streamStart', { providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hello' }] })) as { streamId: string }
    await until(() => expect(sharer.provider.calls).toHaveLength(1))
    sharer.provider.calls[0]!.push([textDelta('Hi'), usageDelta(3, 1)], true)
    const chunks: unknown[] = []
    for (let done = false; !done;) {
      const read = (await ask('streamRead', { streamId, waitMs: 500 })) as { chunks: unknown[]; done: boolean }
      chunks.push(...read.chunks)
      done = read.done
    }
    expect(JSON.stringify(chunks)).toContain('"Hi"')
    expect(chunks.filter(chunk => (chunk as { type: string }).type === 'message_start')).toHaveLength(1)
  })

  it('shows the allowance among the usage figures', async () => {
    const id = await add()
    expect(cachedUsage(id)?.windows).toEqual([
      { kind: 'daily', subject: 'shared_allowance', usedPercent: 0, resetsAt: expect.any(Number) as unknown as number },
    ])
    await sharer.hub.change(state => setPaused(state, sharer.hub.state().credentials[0]!.id, true))
    await until(() => expect(half.state().providers[0]!.status).toBe('paused'))
  })

  it('is untrusted whatever the settings say, and no peer a mod may use', async () => {
    const id = await add()
    expect(resolveProviderTrust({ configs: { [id]: { source: 'shared', trust: 'trusted' } } } as never, id)).toBe('untrusted')
    expect(classifyEndpoint(id)).toMatchObject({ unofficial: true, reasons: ['shared-provider'] })
    expect(runtimePeerInstances().find(peer => peer.id === id)?.source).toBe('shared')
  })

  it('is taken out of the lists when the half stops, and comes back from the file without a connection', async () => {
    const id = await add()
    half.dispose()
    expect(getProviderDefinition(id)).toBeUndefined()
    expect(row(id)?.models ?? []).toEqual([])
    const connections = sharer.relay.urls.length
    half = await start()
    expect(row(id)).toMatchObject({ models: [{ id: MODEL_ROW }] })
    expect(sharer.relay.urls).toHaveLength(connections)
  })

  it('goes with its settings entry', async () => {
    const id = await add()
    setRuntimeProviderConfigs({})
    expect(getProviderDefinition(id)).toBeUndefined()
    await half.removed(id)
    expect(half.state().providers).toEqual([])
  })

  it('keeps its source in the settings', () => {
    const stored = { providers: { configs: { 'shared.0a1b2c3d4e5f': { source: 'shared', displayName: 'Sam' } } } }
    expect(normalizeSettings(stored as never).providers?.configs?.['shared.0a1b2c3d4e5f']).toMatchObject({ source: 'shared', displayName: 'Sam' })
  })
})

it('takes the agreed risk with the invite', async () => {
  await half.act('add', { text: (await sharer.invite()).link, name: 'Ada', riskAccepted: true })
  expect(half.state()).toMatchObject({ providers: [{ autoRunAccepted: true }] })
})

it('refuses a payload an action does not take', async () => {
  await expect(half.act('add', { id: 'x' })).rejects.toMatchObject({ code: 'bad_payload' })
  await expect(half.act('check', { id: 'shared.none' })).rejects.toMatchObject({ code: 'not_found' })
})
