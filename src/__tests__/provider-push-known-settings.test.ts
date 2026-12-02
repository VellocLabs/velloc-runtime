/**
 * Provider configuration reaches the host only from settings that were read:
 * the boot publish waits for a settings file that has not answered, on
 * whichever port is current, and publishes nothing for a file that cannot be
 * read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import {
  ManagerBootServices,
  type ManagerBootServicesHost,
} from '../browser/worker/ManagerBootServices'
import { wipeSettingsMemos } from '../settings/settingsStore'
import { NEXUS_SETTINGS_VERSION } from '../settings/settingsTypes'

const HOME = '/home/u'
const SETTINGS = `${HOME}/.velloc/settings.json`
const ENC = new TextEncoder()
const A_LONG_WAIT_MS = 10 * 60_000
const GOOD = JSON.stringify({ version: NEXUS_SETTINGS_VERSION, memoryMaintenance: 'off' })

type Answer = string | { code: string; message: string; data?: unknown }

/** A host port whose settings read is answered by `answer()`; every route it is asked is recorded. */
function port(name: string, answer: () => Answer) {
  const asked: string[] = []
  const transport = {
    async request(req: { id: string; route: { capability: string; action: string }; payload?: { path?: unknown } }) {
      asked.push(`${req.route.capability}.${req.route.action}`)
      if (req.route.capability === 'fs' && req.route.action === 'readFile') {
        const path = String(req.payload?.path ?? '').split(String.fromCharCode(92)).join('/')
        if (path !== SETTINGS) {
          return { id: req.id, route: req.route, ok: false, error: { code: 'FS_ERROR', message: 'ENOENT: no such file' } }
        }
        const next = answer()
        return typeof next === 'string'
          ? { id: req.id, route: req.route, ok: true, result: ENC.encode(next) }
          : { id: req.id, route: req.route, ok: false, error: next }
      }
      return { id: req.id, route: req.route, ok: true, result: {} }
    },
    subscribeEvents: () => () => {},
  } as unknown as DirectPortBridgeTransport
  return { name, transport, asked, published: () => asked.filter(route => route === 'model.publishProviderConfigs').length }
}

function rig(first: ReturnType<typeof port>) {
  let current = first.transport
  const traces: Array<{ event: string; data: unknown }> = []
  let n = 0
  const host: ManagerBootServicesHost = {
    getDirectBridgeTransport: () => current,
    createBridgeRequestId: () => `r-${++n}`,
    getHomeDir: () => HOME,
    getHostManifest: () => null,
    storageRoot: () => null,
    spawnHeadlessSession: (() => null) as never,
    deliverRoutineToSession: (() => false) as never,
    canDeliverRoutineToSession: (() => false) as never,
    scheduleSummary: () => {},
    isAnySessionBusy: () => false,
    trace: (event: string, data?: unknown) => {
      traces.push({ event, data })
    },
  }
  const services = new ManagerBootServices(host)
  return {
    services,
    traces,
    replacePort(next: ReturnType<typeof port>) {
      current = next.transport
      services.onDirectTransportAttached(next.transport)
    },
  }
}

const NO_ANSWER = { code: 'bridge_timeout', message: 'no answer' }

afterEach(() => {
  wipeSettingsMemos()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the boot publish of provider configuration', () => {
  it('publishes and writes nothing while the settings file cannot be read, then publishes once it is repaired', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let repaired = false
    const denied = port('a', () =>
      repaired
        ? GOOD
        : {
            code: 'FS_ERROR',
            message: 'Failed to read file (EACCES: permission denied)',
            data: { fsCode: 'EACCES' },
          },
    )
    const { services, traces } = rig(denied)

    services.onStorageReady()
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)

    expect(denied.published()).toBe(0)
    expect(denied.asked).not.toContain('fs.writeFile')
    const unread = traces.filter(trace => trace.event === 'nexus_user_settings_unread')
    expect(unread.length).toBeGreaterThan(0)
    expect(unread[0]!.data).toEqual({ path: SETTINGS, kind: 'permanent', cause: 'access' })

    repaired = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(denied.published()).toBe(1)
  })

  it('publishes once a settings file with a syntax error is repaired', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let repaired = false
    const broken = port('a', () => (repaired ? GOOD : '{ not json'))
    const { services } = rig(broken)

    services.onStorageReady()
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(broken.published()).toBe(0)

    repaired = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(broken.published()).toBe(1)
  })

  it('waits for a settings file that answers long after boot, then publishes', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let answers = false
    const slow = port('a', () => (answers ? GOOD : NO_ANSWER))
    const { services } = rig(slow)

    services.onStorageReady()
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(slow.published()).toBe(0)

    answers = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(slow.published()).toBe(1)
  })

  it('publishes on the port that replaced the one it started reading on', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = port('a', () => ({ code: 'transport_disposed', message: 'port replaced' }))
    const second = port('b', () => GOOD)
    const { services, replacePort } = rig(first)

    services.onStorageReady()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(first.published()).toBe(0)

    replacePort(second)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(first.published()).toBe(0)
    expect(second.published()).toBe(1)
  })
})
