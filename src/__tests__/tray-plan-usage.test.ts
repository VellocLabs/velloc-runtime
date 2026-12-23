import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import type { HostPlanUsageGroup } from '../browser/bridge/protocol/systemPrefs'
import { createNativePrimitives } from '../browser/bridge/nativePrimitives'
import { installTrayPlanUsage, trayPlanUsageGroups } from '../browser/runtimeHub/trayPlanUsage'
import { providerUsageState, refreshProviderUsage, resetProviderUsage } from '../models/drivers/providerUsageService'
import { setRuntimeProviderConfigs } from '../models/drivers/runtimeProviders'

const fetchUsage = vi.hoisted(() => vi.fn())
vi.mock('../models/drivers/providerDocuments', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchProviderUsage: fetchUsage,
  reportsUsage: () => true,
}))

const host = {} as BrowserBridgeTransport
const weekly = { windows: [{ kind: 'weekly', usedPercent: 7 }] }

afterEach(() => {
  resetProviderUsage()
  fetchUsage.mockReset()
})

describe('trayPlanUsageGroups', () => {
  it('names the plan, keeps quota windows and drops money-only providers', () => {
    expect(
      trayPlanUsageGroups(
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
            usage: { windows: [], amounts: [{ kind: 'balance', amount: 3, currency: 'USD' }] },
          },
          failed: { checkedAt: 9, error: 'HTTP 401' },
          b: { checkedAt: 7, readAt: 7, usage: { windows: [{ kind: 'weekly', usedPercent: 0 }] } },
        },
        id => id.toUpperCase(),
      ),
    ).toEqual([
      { title: 'B', readAt: 7, windows: [{ kind: 'weekly', usedPercent: 0 }] },
      {
        title: 'A · Max',
        readAt: 5,
        windows: [
          { kind: 'five_hour', usedPercent: 6, resetsAt: 100 },
          { kind: 'free_requests', usedPercent: 2 },
        ],
      },
    ])
  })
})

describe('installTrayPlanUsage', () => {
  let stop = () => {}
  beforeEach(() => setRuntimeProviderConfigs({ acme: { apiKey: 'k' } }))
  afterEach(() => {
    stop()
    setRuntimeProviderConfigs({})
  })

  it('sends new figures, and a failed refresh keeps them with the time they were read', async () => {
    const sent: HostPlanUsageGroup[][] = []
    stop = installTrayPlanUsage(() => async groups => void sent.push(groups))
    fetchUsage.mockResolvedValueOnce(weekly)
    await refreshProviderUsage(host, 'acme', { now: 1_000 })
    expect(sent).toEqual([[{ title: 'Acme', readAt: 1_000, ...weekly }]])

    fetchUsage.mockRejectedValueOnce(new Error('HTTP 500')).mockRejectedValueOnce(new Error('HTTP 500'))
    await refreshProviderUsage(host, 'acme', { force: true, now: 2_000 })
    await refreshProviderUsage(host, 'acme', { force: true, now: 3_000 })
    expect(sent).toHaveLength(1)
    expect(trayPlanUsageGroups(providerUsageState())[0]?.readAt).toBe(1_000)

    fetchUsage.mockResolvedValueOnce(weekly)
    await refreshProviderUsage(host, 'acme', { force: true, now: 4_000 })
    expect(sent[1]?.[0]?.readAt).toBe(4_000)
  })

  it('drops a provider that is removed, and sends nothing for a settings write that changes no line', async () => {
    const sent: HostPlanUsageGroup[][] = []
    stop = installTrayPlanUsage(() => async groups => void sent.push(groups))
    fetchUsage.mockResolvedValueOnce(weekly)
    await refreshProviderUsage(host, 'acme', { now: 1 })
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' }, other: { apiKey: 'k' } })
    expect(sent).toHaveLength(1)
    setRuntimeProviderConfigs({ other: { apiKey: 'k' } })
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual([])
  })

  it('clears what an earlier runtime left in the host once the settings are read', () => {
    const send = vi.fn(async () => {})
    stop = installTrayPlanUsage(() => send)
    setRuntimeProviderConfigs({})
    setRuntimeProviderConfigs({})
    expect(send.mock.calls).toEqual([[[]]])
  })

  it('sends nothing without a host, and sends again after a refused send', async () => {
    let sender: null | (() => Promise<void>) = null
    stop = installTrayPlanUsage(() => sender)
    fetchUsage.mockResolvedValue(weekly)
    await refreshProviderUsage(host, 'acme', { now: 1 })
    sender = vi.fn(() => Promise.reject(new Error('gone')))
    await expect(refreshProviderUsage(host, 'acme', { force: true, now: 2 })).resolves.toBeDefined()
    expect(sender).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    setRuntimeProviderConfigs({ acme: { apiKey: 'k' } })
    expect(sender).toHaveBeenCalledTimes(2)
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
