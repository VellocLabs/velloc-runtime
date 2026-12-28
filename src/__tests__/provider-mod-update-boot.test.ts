/**
 * Provider mods: when the boot builds the update service and starts its schedule (no provider plugin: nothing; no
 * source: a service on demand, no schedule; a plugin with `updates`: the schedule, after the scan).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivePlugin } from '../pluginHost/pluginModel'
import { resolveProviders } from '../mods/provider/providerManifest'

const events: string[] = []
let scanResult: { enabled: ActivePlugin[]; disabled: ActivePlugin[]; errors: unknown[] } = { enabled: [], disabled: [], errors: [] }
const stopSchedule = vi.fn(() => {
  events.push('schedule-stopped')
})
const startSchedule = vi.fn((_service: unknown, _options?: unknown) => {
  events.push('schedule-started')
  return stopSchedule
})
const fakeService = {
  status: vi.fn(async () => []),
  checkNow: vi.fn(),
  checkDue: vi.fn(),
  recordConsent: vi.fn(),
  decline: vi.fn(),
  rollback: vi.fn(),
  recordInitialConsent: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}
const createService = vi.fn((_deps: unknown) => fakeService)
/** What a provider module answers to an event raised in it. */
const moduleCall = vi.fn(async (_providerId: string, _event: string): Promise<{ raised: boolean; value?: unknown }> => ({ raised: false }))

vi.mock('../pluginHost/loadPlugins', async importOriginal => ({
  ...(await importOriginal<typeof import('../pluginHost/loadPlugins')>()),
  gatherPlugins: vi.fn(async () => scanResult),
  loadMarketplaceInstallState: vi.fn(async () => ({ installRegistry: {} })),
}))
vi.mock('../pluginHost/providerPluginConsent', async importOriginal => ({
  ...(await importOriginal<typeof import('../pluginHost/providerPluginConsent')>()),
  readConsentedPluginIds: vi.fn(async () => new Set(['acme@shop'])),
  consentCovers: vi.fn(async (_ctx: unknown, _fs: unknown, identifier: string) => identifier === 'acme@shop'),
}))
vi.mock('../pluginHost/enabledPlugins', () => ({ getEnabledPluginsMap: vi.fn(async () => ({})) }))
vi.mock('../pluginHost/enabledStore', () => ({ loadEffectiveEnabledPlugins: vi.fn(async () => undefined) }))
vi.mock('../pluginHost/providerModUpdates', async importOriginal => ({
  ...(await importOriginal<typeof import('../pluginHost/providerModUpdates')>()),
  startProviderModUpdateSchedule: startSchedule,
}))
vi.mock('../mods/provider/providerModUpdateWiring', () => ({ createProductionUpdateService: createService }))
vi.mock('../mods/provider/providerModRuntimeFactory', () => ({
  createProviderModRuntime: () => ({
    register: () => {
      events.push('registered')
    },
    replace: async () => {
      events.push('registered')
    },
    unregister: () => {},
    dispose: () => {},
    status: () => [],
    call: (providerId: string, event: string) => moduleCall(providerId, event),
  }),
}))

import { checkPluginDescriptor } from '../pluginHost/manifestValidator'
import { resetModProviderDefinitions } from '../config/nexusModelConfig/providers'
import { resetCustomProviderRecords } from '../config/customProviderRegistry'
import {
  disposeProviderModBoot,
  hasProviderUpdateSource,
  providerUpdateScheduleRunning,
  recordProviderPluginConsent,
  reloadProviderMods,
  bootProviderMods,
} from '../mods/provider/providerModBoot'
import { getProviderModHost } from '../mods/provider/providerModHost'
import { lendProviderHostSources, resetProviderHostSources } from '../mods/provider/providerHostSources'
import {
  configureRuntimeProviders,
  isNeverListed,
  resetRuntimeProviders,
  setRuntimeProviderConfigs,
} from '../models/drivers/runtimeProviders'
import { wipeSettingsMemos } from '../settings/settingsStore'
import { NEXUS_SETTINGS_VERSION, type NexusProviderConfig } from '../settings/settingsTypes'
import {
  acquireProviderModUpdateService,
  providerModUpdatesAvailable,
} from '../pluginHost/providerModUpdateHolder'

const PROVIDER = {
  providerApi: 1,
  displayName: 'Zen',
  defaultBaseUrl: 'https://opencode.ai/zen/v1',
  domains: ['opencode.ai'],
  format: 'openai-chat',
  credentials: { methods: ['apiKey'] },
  module: './providers/zen.ts',
}

function plugin(name: string, source: string, extra: Record<string, unknown> = {}): ActivePlugin {
  const path = `/home/u/.velloc/plugins/${name}`
  const providers = { zen: { ...PROVIDER, ...extra } }
  return {
    name,
    manifest: { name, version: '1.0.0', providers: providers as never },
    path,
    source,
    enabled: true,
    providers: resolveProviders(name, path, providers as never),
  }
}

const UPDATES = { updates: { url: 'https://example.com/acme.json' } }

async function boot(): Promise<void> {
  await bootProviderMods({
    homeDir: '/home/u',
    fs: {} as never,
    transport: () => null,
  })
}

beforeEach(() => {
  events.length = 0
  scanResult = { enabled: [], disabled: [], errors: [] }
  vi.clearAllMocks()
})

afterEach(() => {
  disposeProviderModBoot()
  getProviderModHost().dispose()
  resetModProviderDefinitions()
  resetCustomProviderRecords()
})

describe('hasProviderUpdateSource', () => {
  it('is true for a marketplace plugin whose provider names an update source, in either list', () => {
    expect(hasProviderUpdateSource({ enabled: [plugin('a', 'marketplace:a@shop', UPDATES)], disabled: [] })).toBe(true)
    expect(hasProviderUpdateSource({ enabled: [], disabled: [plugin('a', 'marketplace:a@shop', UPDATES)] })).toBe(true)
  })
  it('is false without one, and for a directory plugin (it has no registry entry to update)', () => {
    expect(hasProviderUpdateSource({ enabled: [plugin('a', 'marketplace:a@shop')], disabled: [] })).toBe(false)
    expect(hasProviderUpdateSource({ enabled: [plugin('a', 'user:/x', UPDATES)], disabled: [] })).toBe(false)
    expect(hasProviderUpdateSource({ enabled: [], disabled: [] })).toBe(false)
  })
})

describe('the boot and the update schedule', () => {
  it('a realm with no provider plugin has no service and no schedule', async () => {
    await boot()
    expect(providerModUpdatesAvailable()).toBe(false)
    expect(providerUpdateScheduleRunning()).toBe(false)
    expect(await acquireProviderModUpdateService()).toBeNull()
    expect(createService).not.toHaveBeenCalled()
    expect(startSchedule).not.toHaveBeenCalled()
  })

  it('provider plugins without an update source: a service on demand, no schedule', async () => {
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop')], disabled: [], errors: [] }
    await boot()
    expect(providerModUpdatesAvailable()).toBe(true)
    // Not built until something asks.
    expect(createService).not.toHaveBeenCalled()
    expect(startSchedule).not.toHaveBeenCalled()
    expect(providerUpdateScheduleRunning()).toBe(false)
    expect(await acquireProviderModUpdateService()).toBe(fakeService)
    expect(createService).toHaveBeenCalledTimes(1)
    expect(startSchedule).not.toHaveBeenCalled()
  })

  it('an update source starts the schedule once - after the first scan was registered, not before', async () => {
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop', UPDATES)], disabled: [], errors: [] }
    await boot()
    expect(events).toEqual(['registered', 'schedule-started'])
    expect(startSchedule).toHaveBeenCalledTimes(1)
    expect(providerUpdateScheduleRunning()).toBe(true)
    // A later scan (a plugin changed) does not start a second one, nor build a second service.
    await reloadProviderMods()
    await reloadProviderMods()
    expect(startSchedule).toHaveBeenCalledTimes(1)
    expect(createService).toHaveBeenCalledTimes(1)
  })

  it('removing the last update source, or the last provider plugin, stops the schedule', async () => {
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop', UPDATES)], disabled: [], errors: [] }
    await boot()
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop')], disabled: [], errors: [] }
    await reloadProviderMods()
    expect(stopSchedule).toHaveBeenCalledTimes(1)
    expect(providerUpdateScheduleRunning()).toBe(false)
    expect(providerModUpdatesAvailable()).toBe(true)
    scanResult = { enabled: [], disabled: [], errors: [] }
    await reloadProviderMods()
    expect(providerModUpdatesAvailable()).toBe(false)
  })

  it('disposing the boot stops the schedule', async () => {
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop', UPDATES)], disabled: [], errors: [] }
    await boot()
    expect(providerUpdateScheduleRunning()).toBe(true)
    disposeProviderModBoot()
    expect(stopSchedule).toHaveBeenCalledTimes(1)
    expect(providerUpdateScheduleRunning()).toBe(false)
    expect(providerModUpdatesAvailable()).toBe(false)
  })

  it('a reload before the boot is a no-op: nothing is scanned, nothing scheduled', async () => {
    await reloadProviderMods()
    expect(startSchedule).not.toHaveBeenCalled()
  })
})

describe('a plugin whose apps declare folders and that carries no provider', () => {
  function foldersOnly(source: string): ActivePlugin {
    const path = '/home/u/.velloc/plugins/kit'
    return {
      name: 'kit',
      manifest: {
        name: 'kit',
        version: '1.0.0',
        templates: { board: { title: 'Board', app: { seed: './app', entry: 'board.a2ui', background: './bg.js', backgroundFs: { read: ['~/Downloads'], write: [] } } } },
      } as never,
      path,
      source,
      enabled: true,
    }
  }

  it('from a marketplace: the boot offers the update service and its catalog starts the schedule', async () => {
    scanResult = { enabled: [], disabled: [foldersOnly('marketplace:kit@shop')], errors: [] }
    expect(hasProviderUpdateSource(scanResult)).toBe(true)
    await boot()
    expect(providerModUpdatesAvailable()).toBe(true)
    expect(await acquireProviderModUpdateService()).toBe(fakeService)
    await vi.waitFor(() => expect(providerUpdateScheduleRunning()).toBe(true))
  })

  it('placed by hand in the plugins folder: no service, nothing to consent to', async () => {
    scanResult = { enabled: [foldersOnly('user:/home/u/.velloc/plugins/kit')], disabled: [], errors: [] }
    await boot()
    expect(providerModUpdatesAvailable()).toBe(false)
  })

  it('with agent runs and no folders, from a marketplace: the boot offers the update service and starts the schedule', async () => {
    const plugin = foldersOnly('marketplace:kit@shop')
    plugin.manifest = {
      name: 'kit',
      version: '1.0.0',
      templates: { board: { title: 'Board', app: { seed: './app', entry: 'board.a2ui', background: './bg.js', backgroundAgent: true } } },
    } as never
    scanResult = { enabled: [], disabled: [plugin], errors: [] }
    expect(hasProviderUpdateSource(scanResult)).toBe(true)
    await boot()
    expect(providerModUpdatesAvailable()).toBe(true)
    expect(await acquireProviderModUpdateService()).toBe(fakeService)
    await vi.waitFor(() => expect(providerUpdateScheduleRunning()).toBe(true))
  })
})

describe('the first consent at a built-in install', () => {
  const AT = { homeDir: '/home/at', fs: { at: true } as never }

  it('goes through the service the boot already has', async () => {
    scanResult = { enabled: [plugin('acme', 'marketplace:acme@shop')], disabled: [], errors: [] }
    await boot()
    await recordProviderPluginConsent('acme@shop', AT)
    expect(createService).toHaveBeenCalledTimes(1)
    expect(createService.mock.calls[0]![0]).toMatchObject({ homeDir: '/home/u' })
    expect(fakeService.recordInitialConsent).toHaveBeenCalledExactlyOnceWith('acme@shop')
  })

  it('builds a service over the booted home when no provider plugin was there to make one', async () => {
    await boot()
    await recordProviderPluginConsent('nebius@velloc', AT)
    expect(createService).toHaveBeenCalledTimes(1)
    expect(createService.mock.calls[0]![0]).toMatchObject({ homeDir: '/home/u' })
    expect(fakeService.recordInitialConsent).toHaveBeenCalledExactlyOnceWith('nebius@velloc')
  })

  it('before the boot records over the home it is given', async () => {
    await recordProviderPluginConsent('nebius@velloc', AT)
    expect(createService.mock.calls[0]![0]).toMatchObject({ homeDir: '/home/at', fs: AT.fs })
    expect(fakeService.recordInitialConsent).toHaveBeenCalledExactlyOnceWith('nebius@velloc')
  })

  it('rejects when the service refuses the plugin', async () => {
    fakeService.recordInitialConsent.mockRejectedValueOnce(new Error('nebius@velloc is not an installed provider mod'))
    await expect(recordProviderPluginConsent('nebius@velloc', AT)).rejects.toThrow('not an installed provider mod')
  })
})

describe('the ready-made instance a managed definition asks for', () => {
  const FREE = {
    ...PROVIDER,
    displayName: { en: 'Pool Free', fr: 'Pool gratuit' },
    managedBy: 'router',
    autoCreate: true,
    credentials: { methods: ['anonymous'] },
  }
  const ROUTER = { providerApi: 1, kind: 'router', routesTo: '*', displayName: 'Router', credentials: { methods: ['anonymous'] }, module: './r.js' }

  function router(): ActivePlugin {
    const path = '/home/u/.velloc/plugins/acme'
    const { manifest, errors } = checkPluginDescriptor({ name: 'acme', version: '1.0.0', providers: { router: ROUTER, free: FREE } })
    expect(errors).toEqual([])
    return {
      name: 'acme',
      manifest: manifest!,
      path,
      source: 'marketplace:acme@shop',
      installIdentifier: 'acme@shop',
      enabled: true,
      providers: resolveProviders('acme', path, manifest!.providers!),
    }
  }

  /** settings.json in memory, read by the real settings store. */
  function settingsFs(providers: Record<string, unknown>) {
    const text = JSON.stringify({ version: NEXUS_SETTINGS_VERSION, providers })
    return {
      readFile: vi.fn(async (path: string) => {
        if (path.replace(/\\/g, '/').endsWith('/.velloc/settings.json')) return text
        const error = new Error(`ENOENT: ${path}`) as Error & { code: string }
        error.code = 'ENOENT'
        throw error
      }),
    }
  }

  const writes: Array<{ id: string; config: NexusProviderConfig; options?: { promote?: boolean } }> = []
  let stored: Record<string, NexusProviderConfig> = {}

  beforeEach(() => {
    writes.length = 0
    stored = {}
    wipeSettingsMemos()
    lendProviderHostSources({
      writeProviderConfig: async (id, config, options) => {
        writes.push({ id, config, ...(options ? { options } : {}) })
        stored = { ...stored, [id]: config }
        setRuntimeProviderConfigs(stored)
      },
    })
  })

  afterEach(() => {
    resetProviderHostSources()
    resetRuntimeProviders()
    wipeSettingsMemos()
  })

  it('waits for the stored configs, then writes one keyless instance in the locale, never as the active provider', async () => {
    scanResult = { enabled: [router()], disabled: [], errors: [] }
    const fs = settingsFs({})
    await bootProviderMods({ homeDir: '/home/u', fs: fs as never, transport: () => null, locale: () => 'fr' })
    expect(writes).toEqual([])

    setRuntimeProviderConfigs({})
    await reloadProviderMods()
    expect(writes).toHaveLength(1)
    expect(writes[0]!.id).toMatch(/^mod\.acme\.free\.[a-z0-9]{4}$/)
    expect(writes[0]!.config).toMatchObject({ source: 'mod', modOwner: 'acme@shop', definition: 'mod.acme.free', name: 'Pool gratuit', credentialMode: 'anonymous' })
    expect(writes[0]!.options).toEqual({ promote: false })
  })

  it('reads the removed slots from settings.json and makes none for a definition the person emptied', async () => {
    scanResult = { enabled: [router()], disabled: [], errors: [] }
    const fs = settingsFs({ configs: {}, retiredInstances: { 'mod.acme.free': ['ab12'] } })
    setRuntimeProviderConfigs({})
    await bootProviderMods({ homeDir: '/home/u', fs: fs as never, transport: () => null })
    expect(writes).toEqual([])
  })

  describe('its first listing', () => {
    const POOL = 'mod.acme.free.ab12'
    const POOL_CONFIG: NexusProviderConfig = {
      source: 'mod',
      modOwner: 'acme@shop',
      modVersion: '1.0.0',
      definition: 'mod.acme.free',
      createdAt: 1,
      credentialMode: 'anonymous',
    }
    const transport = { request: vi.fn(async () => ({ ok: false })) } as never
    const caches = new Map<string, string>()

    /** A run of the app over what `stored` and `caches` hold, settings.json read before the scan. */
    async function run(readCache = async (id: string) => caches.get(id), beforeBoot = (): void => {}): Promise<void> {
      scanResult = { enabled: [router()], disabled: [], errors: [] }
      configureRuntimeProviders({
        writeProviderConfig: async (id, config) => {
          stored = { ...stored, [id]: config }
          setRuntimeProviderConfigs(stored)
        },
        readCache,
        writeCache: async (id, text) => void caches.set(id, text),
      })
      setRuntimeProviderConfigs(stored)
      beforeBoot()
      await bootProviderMods({ homeDir: '/home/u', fs: settingsFs({}) as never, transport: () => transport })
      expect(getProviderModHost().registered().map(each => each.definition)).toEqual(['mod.acme.router', 'mod.acme.free'])
    }

    const listed = (): string[] => moduleCall.mock.calls.filter(([, event]) => event === 'provider.models').map(([id]) => id)
    const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20))

    beforeEach(() => {
      caches.clear()
      moduleCall.mockImplementation(async () => ({ raised: true, value: [{ id: 'm', supportsTools: true }] }))
    })

    it('comes with the instance when the plugin is already enabled at the first start', async () => {
      await run()
      expect(writes).toHaveLength(1)
      const id = writes[0]!.id
      await vi.waitFor(() => expect(caches.has(id)).toBe(true))
      expect(JSON.parse(caches.get(id)!)).toMatchObject({ models: [{ id: 'm' }] })
      expect(listed()).toEqual([id])
      expect(await isNeverListed(id)).toBe(false)
    })

    it('is asked for again at the next start when it failed', async () => {
      moduleCall.mockImplementation(async () => {
        throw new Error('no network')
      })
      await run()
      const id = writes[0]!.id
      await vi.waitFor(() => expect(listed()).toEqual([id]))
      await settle()
      expect(caches.has(id)).toBe(false)

      // The next start: a new realm over the same settings and cache.
      disposeProviderModBoot()
      getProviderModHost().dispose()
      resetModProviderDefinitions()
      resetCustomProviderRecords()
      resetRuntimeProviders()
      moduleCall.mockImplementation(async () => ({ raised: true, value: [{ id: 'm', supportsTools: true }] }))
      await run()
      await vi.waitFor(() => expect(caches.has(id)).toBe(true))
      expect(listed()).toEqual([id, id])
      expect(writes).toHaveLength(1)
    })

    it('is not asked for at a start that has it in the cache, however old, also while that cache is still being read', async () => {
      stored = { [POOL]: POOL_CONFIG }
      caches.set(POOL, JSON.stringify({ models: [{ id: 'm', supportsTools: true }], fetchedAt: 1 }))
      let release = (): void => {}
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      let earlier: Promise<boolean> | undefined
      await run(
        async id => {
          await held
          return caches.get(id)
        },
        () => {
          earlier = isNeverListed(POOL)
        },
      )
      await settle()
      release()
      expect(await earlier).toBe(false)
      await settle()
      expect(listed()).toEqual([])
    })

    it('is not asked for when the instance has models picked', async () => {
      stored = { [POOL]: { ...POOL_CONFIG, modelEntries: [{ family: 'm', version: 'latest', id: 'm' }] } }
      await run()
      await settle()
      expect(listed()).toEqual([])
    })
  })
})
