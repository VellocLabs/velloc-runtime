import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { HostPlanUsageGroup } from '../browser/bridge/protocol/systemPrefs'
import { createNativePrimitives } from '../browser/bridge/nativePrimitives'
import {
  installTrayPlanUsage,
  TRAY_USAGE_CHECK_MS,
  TRAY_USAGE_MAX_AGE_MS,
  TRAY_USAGE_READ_WAIT_MS,
  TRAY_USAGE_RETRY_MS,
  trayPlanUsageGroups,
  trayProviderIds,
} from '../browser/runtimeHub/trayPlanUsage'
import { publishHostProviderIcons, resetHostProviderIcons } from '../config/hostProviderIcons'
import type { ProviderDefinition } from '../config/nexusModelConfig/providerDefinition'
import {
  registerModProviderDefinition,
  resetModProviderDefinitions,
  unregisterModProviderDefinition,
} from '../config/nexusModelConfig/providers'
import { refreshProviderUsage, resetProviderUsage } from '../models/drivers/providerUsageService'
import { setRuntimeProviderConfigs } from '../models/drivers/runtimeProviders'

const fetchUsage = vi.hoisted(() => vi.fn())
vi.mock('../models/drivers/providerDocuments', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchProviderUsage: fetchUsage,
  reportsUsage: (id: string) => id !== 'silent',
}))

const host = {} as BrowserBridgeTransport
const pluginProvider = (id: string, managedBy?: string) =>
  registerModProviderDefinition({
    config: { providerId: id, models: [] },
    runtimeOnly: true,
    label: 'Zeta',
    catalogMod: { state: 'ready', plugin: 'zeta', configId: 'zeta@market', credentialMethods: ['apiKey'], managedBy },
  } as unknown as ProviderDefinition)
const weekly = { windows: [{ kind: 'weekly', usedPercent: 7 }] }

afterEach(() => {
  resetProviderUsage()
  fetchUsage.mockReset()
})

describe('trayPlanUsageGroups', () => {
  it('gives every provider a group, with its plan, quota windows and money', () => {
    expect(
      trayPlanUsageGroups(
        ['a', 'money', 'failed', 'unread', 'silent'],
        {
          a: {
            checkedAt: 9,
            readAt: 5,
            usage: {
              planName: 'Max',
              windows: [
                { kind: 'five_hour', usedPercent: 6, resetsAt: 100 },
                { kind: 'daily', subject: 'free_requests', usedPercent: 2 },
              ],
            },
          },
          money: {
            checkedAt: 9,
            readAt: 9,
            usage: {
              windows: [],
              amounts: [
                { kind: 'balance', amount: 3, currency: 'USD' },
                { kind: 'available', amount: 3, currency: 'USD' },
                { kind: 'spent', amount: 1, currency: 'USD', period: 'day' },
                { kind: 'spent', amount: 8, currency: 'USD' },
              ],
            },
          },
          failed: { checkedAt: 9, error: 'HTTP 401' },
        },
        id => id.toUpperCase(),
      ),
    ).toEqual([
      {
        title: 'A · Max',
        readAt: 5,
        windows: [
          { kind: 'five_hour', usedPercent: 6, resetsAt: 100 },
          { kind: 'free_requests', usedPercent: 2 },
        ],
      },
      {
        title: 'MONEY',
        readAt: 9,
        windows: [],
        amounts: [
          { kind: 'balance', amount: 3, currency: 'USD' },
          { kind: 'spent_day', amount: 1, currency: 'USD' },
          { kind: 'spent_total', amount: 8, currency: 'USD' },
        ],
      },
      { title: 'FAILED', readAt: 1, windows: [] },
      { title: 'UNREAD', readAt: 1, windows: [] },
      { title: 'SILENT', readAt: 1, windows: [], reportsUsage: false },
    ])
  })
})

describe('trayProviderIds', () => {
  afterEach(() => {
    resetModProviderDefinitions()
    setRuntimeProviderConfigs({})
  })

  it('lists what is set up and shown on the Models page, in the order of the settings', () => {
    pluginProvider('mod.zeta.main')
    pluginProvider('mod.zeta.pool', 'mod.hub.router')
    setRuntimeProviderConfigs({
      zeta: { apiKey: 'k' },
      'mod.zeta.main': { apiKey: 'k', source: 'mod' },
      'mod.zeta.pool': { apiKey: 'k', source: 'mod' },
      blank: {},
      lent: { apiKey: 'k', managedBy: 'mod.hub.router' },
      'mod.gone.main': { apiKey: 'k', source: 'mod' },
      acme: { apiKey: 'k' },
    })
    expect(trayProviderIds()).toEqual(['zeta', 'mod.zeta.main', 'acme'])
  })
})

describe('installTrayPlanUsage', () => {
  const unread = { title: 'Acme', readAt: 1, windows: [] }
  let stop = () => {}
  let sent: HostPlanUsageGroup[][] = []
  const install = () => {
    sent = []
    stop = installTrayPlanUsage(() => async groups => void sent.push(groups), () => host)
  }
  beforeEach(() => setRuntimeProviderConfigs({ acme: { apiKey: 'k' } }))
  afterEach(() => {
    stop()
    vi.useRealTimers()
    resetHostProviderIcons()
    resetModProviderDefinitions()
    setRuntimeProviderConfigs({})
  })

  it('sends new figures, and a failed refresh keeps them with the time they were read', async () => {
    install()
    fetchUsage.mockResolvedValueOnce(weekly)
    await refreshProviderUsage(host, 'acme', { now: 1_000 })
    expect(sent).toEqual([[{ title: 'Acme', readAt: 1_000, ...weekly }]])

    fetchUsage.mockRejectedValueOnce(new Error('HTTP 500')).mockRejectedValueOnce(new Error('HTTP 500'))
    await refreshProviderUsage(host, 'acme', { force: true, now: 2_000 })
    await refreshProviderUsage(host, 'acme', { force: true, now: 3_000 })
    expect(sent).toHaveLength(1)

    fetchUsage.mockResolvedValueOnce(weekly)
    await refreshProviderUsage(host, 'acme', { force: true, now: 4_000 })
    expect(sent[1]?.[0]?.readAt).toBe(4_000)
  })

  it('follows the providers that are set up, named as the person named them', () => {
    install()
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' }, other: { apiKey: 'k', displayName: 'My relay' } })
    expect(sent).toEqual([[unread, { title: 'My relay', readAt: 1, windows: [] }]])
    setRuntimeProviderConfigs({ acme: { apiKey: 'k2' }, other: { apiKey: 'k', displayName: 'My relay' } })
    expect(sent).toHaveLength(1)
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' } })
    expect(sent[1]).toEqual([unread])
  })

  it("takes a provider's name from the host's catalog once that is read", () => {
    install()
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' } })
    expect(sent).toEqual([[unread]])
    const catalog = { providers: [{ id: 'acme', label: 'AcMe', models: [] }] } as unknown as BrowserLlmCatalog
    publishHostProviderIcons(catalog)
    publishHostProviderIcons(catalog)
    expect(sent.slice(1)).toEqual([[{ ...unread, title: 'AcMe' }]])
  })

  it("follows a plugin's provider as the plugin is turned on and off", () => {
    install()
    setRuntimeProviderConfigs({ 'mod.zeta.main': { apiKey: 'k', source: 'mod' } })
    expect(sent).toEqual([[]])
    pluginProvider('mod.zeta.main')
    expect(sent.at(-1)).toEqual([{ title: 'Zeta', readAt: 1, windows: [] }])
    unregisterModProviderDefinition('mod.zeta.main')
    expect(sent.at(-1)).toEqual([])
  })

  it('clears what an earlier runtime left in the host once the settings are read', () => {
    install()
    setRuntimeProviderConfigs({})
    setRuntimeProviderConfigs({})
    expect(sent).toEqual([[]])
  })

  it('sends nothing without a host, and sends again after a refused send', async () => {
    let sender: null | (() => Promise<void>) = null
    stop = installTrayPlanUsage(() => sender, () => host)
    fetchUsage.mockResolvedValue(weekly)
    await refreshProviderUsage(host, 'acme', { now: 1 })
    sender = vi.fn(() => Promise.reject(new Error('gone')))
    await expect(refreshProviderUsage(host, 'acme', { force: true, now: 2 })).resolves.toBeDefined()
    expect(sender).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' } })
    expect(sender).toHaveBeenCalledTimes(2)
  })

  it('reads a provider no session uses, then again only once its figures are old', async () => {
    vi.useFakeTimers()
    fetchUsage.mockResolvedValue(weekly)
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' }, silent: { apiKey: 'k' } })
    install()
    expect(fetchUsage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_CHECK_MS)
    expect(fetchUsage.mock.calls.map(call => call[1])).toEqual(['acme'])
    expect(sent.at(-1)?.[0]).toMatchObject(weekly)
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_MAX_AGE_MS - TRAY_USAGE_CHECK_MS)
    expect(fetchUsage).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_CHECK_MS)
    expect(fetchUsage).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(2 * TRAY_USAGE_MAX_AGE_MS)
    expect(fetchUsage).toHaveBeenCalledTimes(2)
  })

  it('tries a failed read again soon', async () => {
    vi.useFakeTimers()
    fetchUsage.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(weekly)
    install()
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_CHECK_MS)
    expect(fetchUsage).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_RETRY_MS)
    expect(fetchUsage).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)?.[0]).toMatchObject(weekly)
  })

  it('reads the other providers when one never answers', async () => {
    vi.useFakeTimers()
    fetchUsage.mockImplementation((_host, id) => (id === 'acme' ? new Promise(() => {}) : Promise.resolve(weekly)))
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' }, other: { apiKey: 'k' } })
    install()
    await vi.advanceTimersByTimeAsync(TRAY_USAGE_CHECK_MS + TRAY_USAGE_READ_WAIT_MS)
    expect(sent.at(-1)?.[1]).toMatchObject(weekly)
  })

  it('reads nothing for a host without the menu', async () => {
    vi.useFakeTimers()
    stop = installTrayPlanUsage(() => null, () => host)
    await vi.advanceTimersByTimeAsync(2 * TRAY_USAGE_CHECK_MS)
    expect(fetchUsage).not.toHaveBeenCalled()
  })
})

describe('systemPrefs.setPlanUsage', () => {
  const make = (primitives: string[]) => {
    const request = vi.fn(async (_req: unknown) => ({ ok: true, result: { ok: true } }))
    const api = createNativePrimitives({
      transport: { request } as unknown as BrowserBridgeTransport,
      createRequestId: () => 'r',
      manifest: { capabilities: ['systemPrefs'], primitives } as never,
    })
    return { api, request }
  }

  it('goes to a host that lists it and never to one that does not', async () => {
    const listed = make(['systemPrefs.setPlanUsage'])
    await listed.api.systemPrefs.setPlanUsage([])
    expect(listed.request.mock.calls[0]?.[0]).toMatchObject({
      route: { capability: 'systemPrefs', action: 'setPlanUsage' },
      payload: { groups: [] },
    })
    const older = make([])
    await expect(older.api.systemPrefs.setPlanUsage([])).rejects.toThrow()
    expect(older.request).not.toHaveBeenCalled()
  })
})
