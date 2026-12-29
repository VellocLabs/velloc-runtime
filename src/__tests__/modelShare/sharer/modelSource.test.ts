import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureModelCatalogSource } from '../../../catalog/modelCatalogHolder'
import { MODEL_MAKER_KEYS } from '../../../catalog/snapshotProviders'
import { RESERVED_CUSTOM_PROVIDER_IDS } from '../../../config/customProviderRegistry'
import { NEXUS_MODEL_CONFIG } from '../../../config/nexusModelConfig'
import { findConfiguredModel } from '../../../config/nexusModelConfig/findConfiguredModel'
import { registerProviderRouter } from '../../../models/drivers/providerRouter'
import { choiceProblem } from '../../../browser/modelShare/sharer/sharedModels'
import { DEFAULT_PRICE } from '../../../browser/modelShare/sharer/spending'
import type { ProviderRequestSeam } from '../../../models/drivers/providerRequestSeam'
import type { PeerInstance } from '../../../mods/provider/nouns/providerPeersNoun'

const world = vi.hoisted(() => ({
  instances: [] as unknown[],
  seams: new Map<string, unknown>(),
  prices: new Map<string, unknown>(),
}))
vi.mock('../../../mods/provider/nouns/providerPeersNoun', async original => ({
  ...(await original<object>()),
  runtimePeerInstances: () => world.instances,
}))
vi.mock('../../../mods/provider/nouns/peerModelCost', async original => ({
  ...(await original<object>()),
  runtimePeerCostDeps: async () => ({
    keysOf: (definition: string) => (definition === 'acme' ? ['a-plan'] : []),
    lookup: async (key: string, id: string) => {
      const cost = world.prices.get(`${key}/${id}`)
      return cost ? { cost } : undefined
    },
  }),
}))
vi.mock('../../../models/drivers/providerRequestSeam', async original => ({
  ...(await original<object>()),
  providerRequestSeamFor: (id: string) => world.seams.get(id),
}))

const { createModelSource, FIRST_PRICES_MS, isOwnNetwork } = await import('../../../browser/modelShare/sharer/modelSource')
const { publishListingsChanged, resetRuntimeProviders, setRuntimeProviderConfigs, setSharedProviderListing } = await import('../../../models/drivers/runtimeProviders')

/** A catalog that holds nothing until `download` settles. */
const emptyCatalog = (download: () => Promise<void>) => {
  let source = 'none'
  const refresh = vi.fn(async () => {
    await download()
    source = 'live'
  })
  configureModelCatalogSource(() => ({ status: async () => ({ source, models: 0 }), refresh }) as never)
  return refresh
}

const model = (id: string, picked = true) => ({ id, picked, supportsTools: true, contextWindow: 1000, maxOutputTokens: 100, thinkingTiers: ['high', 'low'] })
const instance = (patch: Partial<PeerInstance> = {}): PeerInstance => ({
  id: 'made-up', definition: 'made-up', label: 'Made up', router: false, source: 'builtin', connected: true, models: [model('m-1')], ...patch,
} as PeerInstance)

beforeEach(() => {
  world.instances = [instance()]
  world.seams.clear()
  world.prices.clear()
  configureModelCatalogSource(() => ({ status: async () => ({ source: 'cache', models: 1 }) }) as never)
})
afterEach(() => {
  vi.useRealTimers()
  configureModelCatalogSource(null)
})

describe('which models can be shared', () => {
  it('is any model of a provider that is set up, and no other', async () => {
    world.instances = [instance(), instance({ id: 'away', connected: false }), instance({ id: 'shared.x', source: 'shared' })]
    const source = createModelSource()
    expect((await source.list()).map(({ providerId }) => providerId)).toEqual(['made-up'])
    expect(await source.find('made-up', 'm-1')).not.toBeNull()
    for (const id of ['away', 'shared.x']) expect(await source.find(id, 'm-1'), id).toBeNull()
  })

  it('is any model of a plugin, whatever the plugin does with requests', async () => {
    const seams: ProviderRequestSeam[] = [
      { request: (() => undefined) as never }, { retry: (() => undefined) as never }, { signNeeds: 'body' } as never,
      { whenReady: () => new Promise(() => undefined) } as never,
    ]
    world.instances = seams.map((seam, at) => {
      world.seams.set(`mod.a.${at}`, seam)
      return instance({ id: `mod.a.${at}`, definition: `mod.a.${at}`, source: 'mod' })
    })
    const source = createModelSource()
    const listed = (await source.list()).map(({ providerId, modelId }) => ({ providerId, modelId, highestTier: null }))
    expect(listed).toHaveLength(seams.length)
    expect(await choiceProblem(source, listed, [])).toBeNull()
  })

  it('is a route of a router too, at no price of its own; what the router manages is offered only through it', async () => {
    world.prices.set('a-plan/m-1', { input: 9, output: 9 })
    const hub = instance({ id: 'mod.hub.main', definition: 'acme', source: 'mod', router: true })
    world.instances = [hub, instance({ id: 'mod.hub.free', source: 'mod', managedBy: 'mod.hub.main' })]
    const source = createModelSource()
    expect(await source.list()).toMatchObject([{ providerId: 'mod.hub.main', router: true, listPrice: null }])
    expect(await source.find('mod.hub.free', 'm-1')).toBeNull()
  })

  it('goes through a router only to its own providers and to those this person set up', async () => {
    const mod = { source: 'mod' } as const
    const hooked = { request: () => undefined }
    for (const id of ['mod.hub.free', 'mod.a.hooked']) world.seams.set(id, hooked)
    world.seams.set('mod.a.plain', {})
    world.instances = [
      instance({ id: 'mod.hub.main', ...mod, router: true }),
      instance({ id: 'mod.hub.free', ...mod, managedBy: 'mod.hub.main' }),
      instance({ id: 'mod.b.free', ...mod, managedBy: 'mod.b.main' }),
      instance({ id: 'mod.b.main', ...mod, router: true }),
      instance({ id: 'mod.a.hooked', ...mod }),
      instance({ id: 'mod.a.plain', ...mod }),
      instance({ id: 'shared.x', source: 'shared' }),
      instance({ id: 'away', connected: false }),
      instance(),
    ]
    const unplug = registerProviderRouter('mod.hub.main', { route: async () => undefined }, { routesTo: '*' })
    expect([...(await createModelSource().membersOf('mod.hub.main'))]).toEqual(['mod.hub.free', 'mod.a.hooked', 'mod.a.plain', 'made-up'])
    unplug()
    expect([...(await createModelSource().membersOf('mod.hub.main'))], 'its own alone').toEqual(['mod.hub.free'])
  })

  it('is counted, sent through a router, at the price of the model it went to', async () => {
    world.prices.set('a-plan/m-1', { input: 2, output: 4 })
    world.instances = [instance({ id: 'acme', definition: 'acme' })]
    const source = createModelSource()
    expect(await source.priceAt('acme', 'm-1')).toMatchObject({ input: 2, output: 4 })
    expect(await source.priceAt('gone', 'm-1')).toEqual(DEFAULT_PRICE)
  })
})

describe('which providers are there', () => {
  it('misses none before the saved ones are read, then goes by those', () => {
    resetRuntimeProviders()
    const source = createModelSource()
    expect(source.hasProvider('acme')).toBe(true)
    let told = 0
    const stop = source.onProvidersChanged(() => { told += 1 })
    setRuntimeProviderConfigs({ acme: {} as never })
    expect([told, source.hasProvider('acme'), source.hasProvider('other')]).toEqual([1, true, false])
    stop()
    setRuntimeProviderConfigs({})
    expect([told, source.hasProvider('acme')]).toEqual([1, false])
    resetRuntimeProviders()
  })
})

describe('where a model runs', () => {
  it.each([
    ['http://localhost:11434', true],
    ['http://127.0.0.1:8080/v1', true],
    ['http://192.168.1.20:1234/v1', true],
    ['http://10.0.0.5', true],
    ['http://172.20.1.1', true],
    ['http://172.40.1.1', false],
    ['http://[fd12:3456::1]:8080', true],
    ['http://studio.local:1234', true],
    ['https://models.example.com/v1', false],
    [undefined, false],
  ])('knows an address of its own network: %s', (address, own) => expect(isOwnNetwork(address)).toBe(own))

  it('goes by the default address of a provider whose own was never typed', async () => {
    world.instances = [instance({ id: 'ollama', definition: 'ollama' })]
    expect((await createModelSource().find('ollama', 'm-1'))!.local).toBe(true)
    world.instances = [instance()]
    expect((await createModelSource().find('made-up', 'm-1'))!.local).toBe(false)
  })

  it('says which provider runs one reply at a time', async () => {
    const { providerId: definition } = NEXUS_MODEL_CONFIG.providers.find(provider => provider.maxConcurrentStreams === 1)!
    world.instances = [instance({ id: 'work', definition })]
    expect((await createModelSource().find('work', 'm-1'))!.oneAtATime).toBe(true)
    world.instances = [instance()]
    expect((await createModelSource().find('made-up', 'm-1'))!.oneAtATime).toBe(false)
  })
})

describe('what is read of a model', () => {
  it('lists the picked models with their limits, tiers in order', async () => {
    world.instances = [instance({ models: [model('m-1'), model('m-2', false)] as never })]
    expect(await createModelSource().list()).toMatchObject([
      { modelId: 'm-1', contextLength: 1000, maxOutputTokens: 100, defaultOutputTokens: 100, thinkingTiers: ['low', 'high'], listPrice: null },
    ])
  })

  it('charges a cached token as input when the list has no price for it, and finds nothing unknown', async () => {
    world.prices.set('made-up/m-1', { input: 2, output: 4 })
    const source = createModelSource()
    expect((await source.find('made-up', 'm-1'))!.listPrice).toEqual({ input: 2, output: 4, cacheRead: 2 })
    expect(await source.find('made-up', 'other')).toBeNull()
    expect(await source.find('other', 'm-1')).toBeNull()
  })

  it('takes the price the maker charges by the token when the provider states 0 or nothing', async () => {
    world.prices.set('made-up/m-1', { input: 0, output: 0, cacheRead: 0 })
    const source = createModelSource()
    expect((await source.find('made-up', 'm-1'))!.listPrice).toBeNull()
    world.prices.set(`${MODEL_MAKER_KEYS[1]}/m-1`, { input: 2, output: 4, cacheRead: 0.5 })
    expect((await source.find('made-up', 'm-1'))!.listPrice).toEqual({ input: 2, output: 4, cacheRead: 0.5 })
    world.prices.set('made-up/m-1', { input: 1, output: 0 })
    expect((await source.find('made-up', 'm-1'))!.listPrice).toEqual({ input: 1, output: 0.6, cacheRead: 1 })
  })

  it.each([
    [{ input: 0, output: 0, cacheRead: 0 }, null],
    [{ input: 0.1, output: 0.4, cacheRead: 0 }, null],
    [{ input: 0.1, output: 3 }, { input: 0.15, output: 3, cacheRead: 0.15 }],
    [{ input: 0.1, output: 3, cacheRead: 0.002 }, { input: 0.15, output: 3, cacheRead: 0.01 }],
  ])('counts no part of a price below the default: %o', async (cost, counted) => {
    world.prices.set('made-up/m-1', cost)
    expect((await createModelSource().find('made-up', 'm-1'))!.listPrice).toEqual(counted)
  })

  it('takes the prices of longer prompts with it, no part of them below the default', async () => {
    const found = async (cost: unknown) => {
      world.prices.set('made-up/m-1', cost)
      return (await createModelSource().find('made-up', 'm-1'))!.listPrice
    }
    // A model below the default until its prompt is long.
    expect(await found({
      input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, longer: [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
    })).toEqual({
      input: 0.15, output: 0.6, cacheRead: 0.01, cacheWrite: 0.15, longer: [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }],
    })
    // What a longer prompt pays for the cache rises as the input does where it is not said.
    expect(await found({ input: 2, output: 4, cacheRead: 0.2, cacheWrite: 2.5, longer: [{ above: 9, input: 4, output: 6 }] })).toEqual({
      input: 2, output: 4, cacheRead: 0.2, cacheWrite: 2.5, longer: [{ above: 9, input: 4, output: 6, cacheRead: 0.4, cacheWrite: 5 }],
    })
    // Still the default for every length.
    expect(await found({ input: 0.01, output: 0.02, longer: [{ above: 9, input: 0.02, output: 0.04, cacheRead: 0.002 }], cacheRead: 0.001 })).toBeNull()
  })

  it.each([
    ['x2-pro', 'acme-x2-pro'],
    ['x2-256k', 'acme-x2'],
    ['x2-256k', 'x2'],
  ])('finds what the maker sells a plan\'s %s as: %s', async (id, sold) => {
    world.instances = [instance({ id: 'acme', definition: 'acme', models: [model(id)] as never })]
    world.prices.set(`a-plan/${id}`, { input: 0, output: 0 })
    world.prices.set(`${MODEL_MAKER_KEYS.at(-1)}/${sold}`, { input: 2, output: 10, cacheRead: 0.2 })
    expect((await createModelSource().find('acme', id))!.listPrice).toEqual({ input: 2, output: 10, cacheRead: 0.2 })
  })

  it('has no list price where the person names the models: a custom provider, a server of their own', async () => {
    world.prices.set(`${MODEL_MAKER_KEYS[0]}/m-1`, { input: 900, output: 900 })
    world.instances = [instance({ source: 'custom' })]
    expect((await createModelSource().find('made-up', 'm-1'))!.listPrice).toBeNull()
    for (const id of ['ollama', ...RESERVED_CUSTOM_PROVIDER_IDS]) {
      world.instances = [instance({ id, definition: id })]
      expect((await createModelSource().find(id, 'm-1'))!.listPrice).toBeNull()
    }
  })

  it('has no price for a version whose built-in row states no name', async () => {
    const { plan, id } = NEXUS_MODEL_CONFIG.providers
      .flatMap(({ providerId, models }) => models.flatMap(({ family }) => (family ? [{ plan: providerId, id: family.replace('*', '5.1') }] : [])))
      .find(({ plan, id }) => { const row = findConfiguredModel(plan, id); return row !== undefined && row.name === undefined })!
    world.instances = [instance({ id: plan, definition: plan, models: [model(id)] as never })]
    expect((await createModelSource().find(plan, id))!.listPrice).toBeNull()
  })

  it('finds a model by its built-in name, never by one that was typed, when its id does not tell which it is', async () => {
    const idOf = (plan: string): string => `${plan}-for-coding-highspeed`
    const { providerId: plan } = NEXUS_MODEL_CONFIG.providers.find(({ providerId }) =>
      findConfiguredModel(providerId, idOf(providerId))?.name === 'K2.7 Code Highspeed')!
    world.instances = [instance({ id: plan, definition: plan, models: [{ ...model(idOf(plan)), name: 'Typed' }] as never })]
    world.prices.set(`${MODEL_MAKER_KEYS[0]}/${plan}-Typed`, { input: 900, output: 900 })
    world.prices.set(`${MODEL_MAKER_KEYS[1]}/${plan}-K2.7-Code-Highspeed`, { input: 2, output: 10, cacheRead: 0.2 })
    expect((await createModelSource().find(plan, idOf(plan)))!.listPrice).toEqual({ input: 2, output: 10, cacheRead: 0.2 })
  })
})

describe('a change of what the models can do', () => {
  it('is told for a new listing, new catalog figures and changed settings, until it is ended', async () => {
    const told = vi.fn()
    const stop = createModelSource().onModelsChanged(told)
    setSharedProviderListing('made-up', [{ id: 'm-1', supportsTools: true, contextWindow: 1_048_576 }])
    expect(told).toHaveBeenCalledTimes(1)
    await publishListingsChanged(['made-up'])
    expect(told).toHaveBeenCalledTimes(2)
    setRuntimeProviderConfigs({})
    expect(told).toHaveBeenCalledTimes(3)
    stop()
    await publishListingsChanged(['made-up'])
    expect(told).toHaveBeenCalledTimes(3)
  })

  it('is told for new prices, until it is ended', async () => {
    const listeners = new Set<() => void>()
    const onUpdated = vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
    configureModelCatalogSource(() => ({ onUpdated }) as never)
    const told = vi.fn()
    const stop = createModelSource().onModelsChanged(told)
    await vi.waitFor(() => expect(listeners.size).toBe(1))
    for (const listener of listeners) listener()
    expect(told).toHaveBeenCalledTimes(1)
    stop()
    expect(listeners.size).toBe(0)
    createModelSource().onModelsChanged(told)()
    await new Promise(resolve => setTimeout(resolve))
    expect(onUpdated).toHaveBeenCalledTimes(1)
  })
})

describe('prices that are still to be downloaded', () => {
  it('are waited for by the list', async () => {
    let arrive = (): void => undefined
    const refresh = emptyCatalog(() => new Promise(resolve => { arrive = resolve }))
    const source = createModelSource()
    const list = source.list()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
    world.prices.set('made-up/m-1', { input: 2, output: 4 })
    arrive()
    expect((await list)[0]!.listPrice).toMatchObject({ input: 2, output: 4 })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('hold up neither a request nor, for ever, the list', async () => {
    vi.useFakeTimers()
    const refresh = emptyCatalog(() => new Promise(() => undefined))
    const source = createModelSource()
    expect((await source.find('made-up', 'm-1'))!.listPrice).toBeNull()
    expect(refresh).not.toHaveBeenCalled()
    let settled = false
    const list = source.list().finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(FIRST_PRICES_MS - 1)
    expect([refresh.mock.calls.length, settled]).toEqual([1, false])
    await vi.advanceTimersByTimeAsync(1)
    expect(await list).toMatchObject([{ modelId: 'm-1', listPrice: null }])
  })

  it('leave the models listed when the download fails, and are not asked for again', async () => {
    const refresh = emptyCatalog(async () => { throw new Error('offline') })
    const source = createModelSource()
    expect(await source.list()).toMatchObject([{ modelId: 'm-1', listPrice: null }])
    await source.list()
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

describe('making sure of the prices before a share is made', () => {
  const M1 = [{ providerId: 'made-up', modelId: 'm-1' }]
  const catalog = (source: string, download: () => Promise<string>) => {
    let lastError: string | undefined
    const status = async () => ({ source, models: 1, lastError })
    const refresh = vi.fn(async () => {
      try {
        source = await download()
      } catch (error) {
        lastError = String(error)
      }
      return status()
    })
    configureModelCatalogSource(() => ({ status, refresh, onUpdated: () => () => undefined }) as never)
    return refresh
  }

  it.each(['none', 'snapshot'])('downloads the list when there is only %s', async before => {
    const refresh = catalog(before, async () => 'live')
    expect(await createModelSource().lacksPrices(M1)).toBe(false)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('downloads nothing when it was downloaded before, or when no model could have a price', async () => {
    let refresh = catalog('cache', async () => 'live')
    expect(await createModelSource().lacksPrices(M1)).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
    refresh = catalog('none', async () => 'none')
    world.instances = [instance({ source: 'custom' })]
    expect(await createModelSource().lacksPrices(M1)).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('is done by the first list already, so that the prices shown are those that are fixed', async () => {
    const refresh = catalog('snapshot', async () => {
      world.prices.set('made-up/m-1', { input: 2, output: 4 })
      return 'live'
    })
    const source = createModelSource()
    expect((await source.list())[0]!.listPrice).toMatchObject({ input: 2, output: 4 })
    expect(await source.lacksPrices(M1)).toBe(false)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('is done, too, when the download brings nothing newer than what came with the app', async () => {
    catalog('snapshot', async () => 'snapshot')
    expect(await createModelSource().lacksPrices(M1)).toBe(false)
  })

  it('goes on after a failed download when what is there has the price, and not otherwise', async () => {
    catalog('snapshot', async () => { throw new Error('offline') })
    expect(await createModelSource().lacksPrices(M1)).toBe(true)
    world.prices.set('made-up/m-1', { input: 2, output: 4 })
    expect(await createModelSource().lacksPrices(M1)).toBe(false)
  })

  it('does not wait for a download without end', async () => {
    vi.useFakeTimers()
    catalog('none', () => new Promise(() => undefined))
    const asked = createModelSource().lacksPrices(M1)
    await vi.advanceTimersByTimeAsync(FIRST_PRICES_MS)
    expect(await asked).toBe(true)
  })
})
