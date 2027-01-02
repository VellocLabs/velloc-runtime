import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { modelSpeedOf, putSharedModelSpeeds } from '../../../models/usage/modelSpeedService'
import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import { forgetHostFactsForTesting, rememberHostFacts } from '../../../browser/bridge/hostFacts'
import { startConsumerHalf } from '../../../browser/modelShare/consumer/consumerHalf'
import type { AddOutcome, InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { forgetLinuxDistributionForTesting } from '../../../browser/modelShare/linuxDistribution'
import type { SharedProvidersHalf } from '../../../browser/modelShare/sharedProvidersGate'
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
import { memoryDeviceKeys, memoryKeySlots, newDeviceKey, type MemoryKeySlots } from '../../deviceKey/memoryKeys'
import { until } from '../channel/harness'
import { onStatementRenewal } from '../../../browser/modelShare/statementRenewal'
import { memoryFiles, setPaused, textDelta, usageDelta, type MemoryFiles } from '../sharer/fixtures'
import { testIssuer } from '../statements'
import { MODEL_ROW, RELAY_BASE, sharerRig, type SharerRig } from './rig'

let sharer: SharerRig
let issuer: Awaited<ReturnType<typeof testIssuer>>
let half: SharedProvidersHalf
/** By the key they belong to. */
let files: Map<string, MemoryFiles>
const keys = memoryDeviceKeys()
/** The other keys of this computer. */
let slots: MemoryKeySlots
let canRemove = true
/** What is remembered of the account, by key. */
let account: { keyId: string; text: string } | null = null
const publish = vi.fn()
const onKeyTold = vi.fn()

const start = (context: object = {}) =>
  startConsumerHalf(() => context as never, {
    relay: { base: RELAY_BASE, createSocket: url => sharer.relay.createSocket(url) },
    publish,
    files: keyId => files.get(keyId) ?? files.set(keyId, memoryFiles()).get(keyId)!,
    keys,
    slots,
    accountFiles: keyId => ({ read: async () => (account?.keyId === keyId ? new TextEncoder().encode(account.text) : null) }),
    statementWaitMs: 50,
    onKeyTold,
    now: () => sharer.clock.ms,
  })
const add = async (): Promise<string> => {
  const added = (await half.act('add', { text: (await sharer.invite()).link })) as AddOutcome
  if (!added.ok) throw new Error(added.refusal)
  return added.id
}
const row = (id: string) => runtimeProviderCatalogRows().find(provider => provider.id === id)

beforeEach(async () => {
  issuer = await testIssuer()
  account = null
  sharer = await sharerRig({}, undefined, undefined, {}, { userIssuer: issuer.issuer })
  files = new Map()
  slots = memoryKeySlots()
  onKeyTold.mockClear()
  canRemove = true
  keys.problem = null
  configureRuntimeProviders({
    writeProviderConfig: async (id, config) => setRuntimeProviderConfigs({ ...runtimeProviderConfigs(), [id]: config }),
    readCache: async () => undefined,
    writeCache: async () => { throw new Error('a shared listing is not cached') },
    removeProviderConfig: async id => {
      if (!canRemove) throw new Error('locked')
      const { [id]: _gone, ...rest } = runtimeProviderConfigs()
      setRuntimeProviderConfigs(rest)
    },
  })
  setRuntimeProviderConfigs({})
  half = await start()
})
afterEach(async () => {
  await half.dispose()
  await sharer.dispose()
  resetRuntimeProviders()
  resetProviderUsage()
  configureRuntimeProviders(undefined)
  __setUiChannelForTest(null)
})

describe('the user id', () => {
  /** Remembers a sign-in with a statement that was made so many seconds ago. */
  const signedIn = async (ago = 0): Promise<void> => {
    const key = await keys.obtain()
    const userStatement = await issuer.sign({ sub: 'mia', key: key.publicText, iat: sharer.clock.ms / 1000 - ago })
    account = {
      keyId: key.fingerprint,
      text: JSON.stringify({ version: 2, saved: {
        session: 's', deviceId: 'd', fingerprint: key.fingerprint, via: 'github', syncedName: null, userStatement,
        account: { id: 'mia', name: 'Mia', picture: null, identities: [{ provider: 'github', email: 'mia@example.com', login: 'mia' }] },
      } }),
    }
  }
  const shown = (): string | null => sharer.hub.state().credentials[0]!.user?.id ?? null

  it('of the account that has this key is shown with the invite', async () => {
    __setUiChannelForTest('beta')
    await signedIn()
    await add()
    expect(shown()).toBe('mia')
  })

  it.each([
    ['comes in time', 'mia', () => signedIn()],
    ['fails', null, () => Promise.reject(new Error('unreachable'))],
    ['takes too long', null, () => new Promise<void>(() => {})],
  ] as const)('that has run out is renewed before the invite is accepted: it %s', async (_what, id, renewal) => {
    __setUiChannelForTest('beta')
    await signedIn(25 * 3600)
    const renew = vi.fn(renewal)
    onTestFinished(onStatementRenewal(renew))
    await add()
    expect(renew).toHaveBeenCalledTimes(1)
    expect(shown()).toBe(id)
  })

  it('that still counts is shown without a renewal', async () => {
    __setUiChannelForTest('beta')
    await signedIn()
    const renew = vi.fn(async () => undefined)
    onTestFinished(onStatementRenewal(renew))
    await add()
    expect(renew).not.toHaveBeenCalled()
  })

  it.each([
    ['nobody is signed in', 'beta', async (): Promise<void> => undefined],
    ['the statement has run out', 'beta', () => signedIn(25 * 3600)],
    ['the channel has no sign-in', 'stable', () => signedIn()],
  ] as const)('is not shown when %s, and the invite is accepted all the same', async (_when, channel, prepare) => {
    __setUiChannelForTest(channel)
    await prepare()
    await add()
    expect(shown()).toBeNull()
  })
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
      { kind: 'daily', subject: 'shared_allowance', usedPercent: 0, resetsAt: expect.any(Number) as unknown as number, share: { name: 'Sam', sharer: 'Sam', used: 0, total: 15_000, start: 15_000 } },
    ])
    setRuntimeProviderConfigs({ [id]: { source: 'shared', displayName: 'My friend' } })
    expect(cachedUsage(id)?.windows[0]!.share!.name).toBe('My friend')
    await sharer.hub.change(state => setPaused(state, sharer.hub.state().credentials[0]!.id, true))
    await until(() => expect(half.state().providers[0]!.status).toBe('paused'))
  })

  it('shows a budget among the usage figures, with no time at which it begins anew', async () => {
    const id = await add()
    await sharer.hub.change(state => ({
      ok: true, value: null,
      state: {
        ...state,
        invites: state.invites.map(invite => ({ ...invite, rules: { ...invite.rules!, balance: { ...invite.rules!.balance, period: 'none' as const } } })),
      },
    }))
    await until(() => expect(cachedUsage(id)?.windows).toEqual([{ kind: 'daily', subject: 'shared_budget', usedPercent: 0, share: { name: 'Sam', sharer: 'Sam', used: 0, total: 15_000, start: 15_000 } }]))
    expect(half.state().providers[0]!.allowance).toMatchObject({ isBudget: true, resetsAt: 0 })
  })

  it('keeps the balances of two invites apart: what is used of one is not of the other', async () => {
    const join = async (displayName: string, patch: Parameters<SharerRig['invite']>[0]): Promise<string> => {
      const added = (await half.act('add', { text: (await sharer.invite(patch)).link, displayName })) as AddOutcome
      if (!added.ok) throw new Error(added.refusal)
      return added.id
    }
    // Who is not signed in has half of it.
    const daily = await join('Work', { dailyAllowance: 100_000 })
    const budget = await join('Home', { dailyAllowance: 40_000, period: 'none' })
    const shareOf = (id: string) => cachedUsage(id)?.windows.map(({ subject, usedPercent, share }) => ({ subject, usedPercent, share }))
    const isUnused = { subject: 'shared_budget', usedPercent: 0, share: { name: 'Home', sharer: 'Sam', used: 0, total: 20_000, start: 20_000 } }
    expect(shareOf(budget)).toEqual([isUnused])

    const use = async (id: string, tokens: number): Promise<void> => {
      const via = withModelProviders({} as BrowserBridgeTransport)
      const payload = { providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hello' }] }
      const before = sharer.provider.calls.length
      await via.request({ route: { capability: 'model', action: 'streamStart' }, payload } as never)
      await until(() => expect(sharer.provider.calls).toHaveLength(before + 1))
      // Three dollars for a million of each.
      sharer.provider.calls[before]!.push([textDelta('Hi'), usageDelta(tokens, tokens)], true)
    }
    await use(daily, 151_000)
    await until(() => expect(shareOf(daily)).toEqual([{ subject: 'shared_allowance', usedPercent: 9, share: { name: 'Work', sharer: 'Sam', used: 4_530, total: 50_000, start: 50_000 } }]))
    expect(shareOf(budget)).toEqual([isUnused])
    await use(budget, 100_000)
    await until(() => expect(shareOf(budget)).toEqual([{ subject: 'shared_budget', usedPercent: 15, share: { name: 'Home', sharer: 'Sam', used: 3_000, total: 20_000, start: 20_000 } }]))
    expect(shareOf(daily)).toMatchObject([{ share: { used: 4_530, total: 50_000 } }])
  })

  it('is untrusted whatever the settings say, and no peer a mod may use', async () => {
    const id = await add()
    expect(resolveProviderTrust({ configs: { [id]: { source: 'shared', trust: 'trusted' } } } as never, id)).toBe('untrusted')
    expect(classifyEndpoint(id)).toMatchObject({ unofficial: true, reasons: ['shared-provider'] })
    expect(runtimePeerInstances().find(peer => peer.id === id)?.source).toBe('shared')
  })

  it('is taken out of the lists when the half stops, and comes back from the file without a connection', async () => {
    const id = await add()
    await half.dispose()
    expect(getProviderDefinition(id)).toBeUndefined()
    expect(row(id)?.models ?? []).toEqual([])
    const connections = sharer.relay.urls.length
    half = await start()
    expect(row(id)).toMatchObject({ models: [{ id: MODEL_ROW }] })
    expect(sharer.relay.urls).toHaveLength(connections)
  })

  it('takes the sharer\u2019s speed figures out with the models when the half stops', async () => {
    const id = await add()
    putSharedModelSpeeds(id, { [MODEL_ROW]: { firstTokenMs: 1450 } })
    expect(modelSpeedOf(id, MODEL_ROW)).toEqual({ firstTokenMs: 1450 })
    await half.dispose()
    expect(modelSpeedOf(id, MODEL_ROW)).toBeUndefined()
    half = await start()
  })

  it('belongs to the key its place was taken with', async () => {
    const id = await add()
    const { key } = keys
    expect(half.keyId).toBe(key!.fingerprint)
    await half.dispose()
    keys.key = await newDeviceKey()
    half = await start()
    expect([half.keyId, half.state().providers, getProviderDefinition(id)]).toEqual([keys.key.fingerprint, [], undefined])
    // Its entry waits in the settings.
    expect(runtimeProviderConfigs()[id]).toBeDefined()
    await half.dispose()
    keys.key = key
    half = await start()
    expect(half.state()).toMatchObject({ providers: [{ id, status: 'online' }] })
  })

  it('proves nothing with another key that was put in use before the half ended', async () => {
    const id = await add()
    keys.key = await newDeviceKey()
    const asked = sharer.relay.urls.length
    expect(await half.act('add', { text: (await sharer.invite()).link, name: 'Ada' })).toMatchObject({ ok: false })
    expect(half.state().providers.map(one => one.id)).toEqual([id])
    expect(sharer.relay.urls).toHaveLength(asked)
  })

  it('keeps the place of an invite that was being redeemed when the half ended', async () => {
    const { link } = await sharer.invite()
    const dialled = sharer.relay.urls.length
    const adding = half.act('add', { text: link }) as Promise<AddOutcome & { ok: true }>
    await until(() => expect(sharer.relay.urls.length).toBeGreaterThan(dialled))
    await half.dispose()
    const { id } = await adding
    half = await start()
    expect(half.state()).toMatchObject({ providers: [{ id }] })
    expect(await half.act('check', { id })).toEqual({ status: 'online' })
  })

  it('takes no invite once it has ended', async () => {
    const { link } = await sharer.invite()
    await half.dispose()
    await expect(half.act('add', { text: link })).rejects.toMatchObject({ code: 'conflict' })
    half = await start()
    expect(half.state().providers).toEqual([])
  })

  it('is listed by its name, with what is wrong, while the key cannot be told', async () => {
    const id = await add()
    const { link } = await sharer.invite()
    await half.dispose()
    keys.problem = 'client_outdated'
    const asked = sharer.relay.urls.length
    half = await start()
    expect(half.keyId).toBeUndefined()
    expect(half.state().providers).toMatchObject([{ id, sharerName: 'Sam', status: 'client_outdated', models: [] }])
    expect(row(id)).toMatchObject({ label: 'Sam', models: [] })
    expect(await half.act('check', { id })).toEqual({ status: 'client_outdated' })
    expect(await half.act('replaceInvite', { id, text: link })).toEqual({ ok: false, refusal: 'client_outdated' })
    await expect(half.act('setDirect', { id, on: false })).rejects.toMatchObject({ code: 'conflict' })
    expect(await half.act('add', { text: link })).toMatchObject({ ok: false, refusal: 'client_outdated' })
    expect(sharer.relay.urls).toHaveLength(asked)
    expect(onKeyTold).not.toHaveBeenCalled()
    keys.problem = null
    await half.act('check', { id })
    expect(onKeyTold.mock.calls).toEqual([[keys.key!.fingerprint]])
    setRuntimeProviderConfigs({})
    expect(half.state().providers).toEqual([])
    keys.problem = 'key_unavailable'
    await expect(start()).rejects.toMatchObject({ code: 'key_unavailable' })
  })

  describe('beside what is shared with another key of this computer', () => {
    /** A provider of the key in use, and one of the key in another slot. */
    const both = async () => {
      const theirs = await add()
      await half.dispose()
      slots.held.set('acc1', keys.key!)
      keys.key = await newDeviceKey()
      half = await start()
      return { theirs, id: await add() }
    }

    it('lists only its own while the key cannot be told', async () => {
      const { id } = await both()
      await half.dispose()
      keys.problem = 'client_outdated'
      half = await start()
      expect(half.state().providers.map(one => one.id)).toEqual([id])
    })

    it('makes room for another key with a yes, without what was shared with the lost one', async () => {
      const { id, theirs } = await both()
      const lost = keys.key!.fingerprint
      await expect(half.act('startOver', {})).rejects.toMatchObject({ code: 'conflict' })
      expect(keys.key!.fingerprint).toBe(lost)
      keys.problem = 'key_unreadable'
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(Object.keys(runtimeProviderConfigs())).toEqual([theirs])
      expect(runtimeProviderConfigs()[id]).toBeUndefined()
      expect(keys.key!.fingerprint).not.toBe(lost)
      expect(onKeyTold.mock.calls).toEqual([[keys.key!.fingerprint]])
    })

    it('keeps the lost key while an entry cannot be removed, so that it can be asked for again', async () => {
      const { id } = await both()
      const lost = keys.key!.fingerprint
      keys.problem = 'key_unreadable'
      canRemove = false
      await expect(half.act('startOver', {})).rejects.toThrow('locked')
      expect(keys.key!.fingerprint).toBe(lost)
      canRemove = true
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(runtimeProviderConfigs()[id]).toBeUndefined()
    })

    it('knows a provider of the other key also when no more than its id can be read', async () => {
      const { id, theirs } = await both()
      await half.dispose()
      const file = files.get(slots.held.get('acc1')!.fingerprint)!
      const bytes = await file.read()
      const { providers } = JSON.parse(new TextDecoder().decode(bytes!)) as { providers: Array<{ id: string }> }
      file.read = async () => new TextEncoder().encode(JSON.stringify({ providers: providers.map(row => ({ id: row.id, status: 'of a newer version' })) }))
      keys.problem = 'client_outdated'
      half = await start()
      expect(half.state().providers.map(one => one.id)).toEqual([id])
      expect(runtimeProviderConfigs()[theirs]).toBeDefined()
    })

    it('gives up no key and removes nothing once the host can read none of them', async () => {
      const { id } = await both()
      await half.dispose()
      const lost = keys.key!
      keys.problem = 'key_unreadable'
      keys.key = null
      half = await start()
      const status = () => half.state().providers.map(one => [one.id, one.status])
      expect(status()).toEqual([[id, 'key_unreadable']])
      const before = Object.keys(runtimeProviderConfigs())
      keys.problem = slots.unread = 'client_outdated'
      keys.key = lost
      await expect(half.act('startOver', {})).rejects.toMatchObject({ code: 'conflict' })
      expect(status()).toEqual([[id, 'client_outdated']])
      expect(Object.keys(runtimeProviderConfigs())).toEqual(before)
      expect(keys.key).toBe(lost)
      expect(onKeyTold).not.toHaveBeenCalled()
      // A check finds the same, both ways.
      keys.problem = 'key_unreadable'
      keys.key = null
      expect(await half.act('check', { id })).toEqual({ status: 'key_unreadable' })
      expect(status()).toEqual([[id, 'key_unreadable']])
      keys.problem = 'client_outdated'
      expect(await half.act('check', { id })).toEqual({ status: 'client_outdated' })
      expect(status()).toEqual([[id, 'client_outdated']])
    })

    it('knows whose each provider is once the host can read its keys again', async () => {
      const { id, theirs } = await both()
      await half.dispose()
      keys.problem = slots.unread = 'client_outdated'
      keys.key = null
      half = await start()
      expect(half.state().providers).toHaveLength(2)
      keys.problem = 'key_unreadable'
      slots.unread = null
      expect(await half.act('check', { id })).toEqual({ status: 'key_unreadable' })
      expect(half.state().providers.map(one => one.id)).toEqual([id])
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(Object.keys(runtimeProviderConfigs())).toEqual([theirs])
    })

    it('waits with starting over while it cannot tell any more whose each is', async () => {
      const { id, theirs } = await both()
      await half.dispose()
      keys.problem = 'key_unreadable'
      keys.key = null
      half = await start()
      const file = files.get(slots.held.get('acc1')!.fingerprint)!
      const { read } = file
      file.read = async () => { throw new Error('locked') }
      await expect(half.act('startOver', {})).rejects.toMatchObject({ code: 'conflict' })
      expect(keys.problem).toBe('key_unreadable')
      expect(runtimeProviderConfigs()[id]).toBeDefined()
      file.read = read
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(Object.keys(runtimeProviderConfigs())).toEqual([theirs])
    })

    it.each([true, false])('starts over without any of them when the file of all keys is damaged, before the half started: %s', async before => {
      const { id, theirs } = await both()
      if (before) await half.dispose()
      keys.problem = slots.unread = 'key_unreadable'
      keys.key = null
      if (before) {
        half = await start()
        expect(half.state().providers.map(one => [one.id, one.status]).sort()).toEqual([[id, 'key_unreadable'], [theirs, 'key_unreadable']].sort())
      }
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(runtimeProviderConfigs()).toEqual({})
      expect(onKeyTold.mock.calls).toEqual([[keys.key!.fingerprint]])
    })

    it('deletes nothing when it cannot tell whose it is', async () => {
      const { id, theirs } = await both()
      await half.dispose()
      keys.problem = 'key_unreadable'
      keys.key = null
      files.get(slots.held.get('acc1')!.fingerprint)!.read = async () => { throw new Error('locked') }
      half = await start()
      expect(half.state().providers).toHaveLength(2)
      expect(await half.act('startOver', {})).toEqual({ ok: true })
      expect(Object.keys(runtimeProviderConfigs()).sort()).toEqual([id, theirs].sort())
    })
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

it('shows the distribution of a Linux computer before it is sent, and sends just that', async () => {
  onTestFinished(() => {
    forgetHostFactsForTesting()
    forgetLinuxDistributionForTesting()
  })
  rememberHostFacts({ osVersion: 'Linux 7.0.0-56-generic', appVersion: '1.155.4.91' })
  await half.dispose()
  const data = new TextEncoder().encode('NAME="Ubuntu"\nVERSION_ID="24.04"\n')
  half = await start({ host: { request: async () => ({ ok: true, result: { data } }) } })
  const { link } = await sharer.invite({ asks: ['system'] })
  const preview = (await half.act('preview', { text: link })) as Extract<InvitePreview, { ok: true }>
  expect(preview.system).toMatchObject({ os: 'Ubuntu 24.04', version: '1.155.4.91' })
  expect(await half.act('add', { text: link })).toMatchObject({ ok: true })
  expect(sharer.hub.state().credentials[0]!.info.system).toEqual(preview.system)
})

it('takes the agreed risk with the invite', async () => {
  await half.act('add', { text: (await sharer.invite()).link, name: 'Ada', riskAccepted: true })
  expect(half.state()).toMatchObject({ providers: [{ autoRunAccepted: true }] })
})

it('refuses a payload an action does not take', async () => {
  await expect(half.act('add', { id: 'x' })).rejects.toMatchObject({ code: 'bad_payload' })
  await expect(half.act('check', { id: 'shared.none' })).rejects.toMatchObject({ code: 'not_found' })
})
