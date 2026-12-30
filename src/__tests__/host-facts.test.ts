import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import {
  forgetHostFactsForTesting,
  hostFacts,
  normalizeHostFacts,
  rememberHostFacts,
} from '../browser/bridge/hostFacts'
import { normalizeBrowserHostManifest } from '../browser/bridge/protocol/manifest'
import { PortMessageRouter } from '../browser/worker/PortMessageRouter'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import { probeHostShells, type TerminalHost } from '../terminal/TerminalService'
import {
  resolveHomeDirViaBridge,
  resolveHomeDirViaBridgeShared,
} from '../utils/resolveHomeDirViaBridge'
import { resolveRuntimeCwd } from '../utils/resolveRuntimeCwd'
import { createBrowserFsOperations } from '../utils/BrowserFsOperations'
import { resolveHostHome } from '../browser/runtimeHub/hostFs'
import { readCliProbeEnv } from '../terminal/cliAgents'

type Route = { capability: string; action: string }

/** A transport whose answers come from `answer`; every asked route is recorded. */
function recordingTransport(answer: (route: Route) => unknown) {
  const asked: string[] = []
  const transport = {
    request: vi.fn(async (request: { route: Route }) => {
      asked.push(`${request.route.capability}.${request.route.action}`)
      return answer(request.route)
    }),
  } as unknown as BrowserBridgeTransport
  return { transport, asked }
}

const runtimeConfig = { createUUID: () => 'id' } as unknown as RuntimeConfig

afterEach(() => {
  forgetHostFactsForTesting()
  vi.useRealTimers()
})

describe('normalizeHostFacts', () => {
  it('keeps the known fields and drops everything else', () => {
    expect(
      normalizeHostFacts({
        home: 'C:\\Users\\u',
        cwd: 'C:\\Users\\u\\AppData\\Local\\Velloc',
        tempDir: 'C:\\Users\\u\\AppData\\Local\\Temp',
        platform: 'win32',
        osVersion: 'Windows 11 Pro 10.0.26200',
        shell: 'bash',
        powershell: 'pwsh',
        appVersion: '1.2.3.4',
        hostName: 'desk',
        shells: { bash: true, powershell: false },
        extra: 'ignored',
      }),
    ).toEqual({
      home: 'C:\\Users\\u',
      cwd: 'C:\\Users\\u\\AppData\\Local\\Velloc',
      tempDir: 'C:\\Users\\u\\AppData\\Local\\Temp',
      platform: 'win32',
      osVersion: 'Windows 11 Pro 10.0.26200',
      shell: 'bash',
      powershell: 'pwsh',
      appVersion: '1.2.3.4',
      hostName: 'desk',
      shells: { bash: true, powershell: false },
    })
  })

  it('drops a cwd that is not absolute', () => {
    expect(normalizeHostFacts({ cwd: 'relative/dir', platform: 'linux' })).toEqual({ platform: 'linux' })
    expect(normalizeHostFacts({ cwd: '.', home: '/home/u' })).toEqual({ home: '/home/u' })
    expect(normalizeHostFacts({ cwd: '/opt/app' })).toEqual({ cwd: '/opt/app' })
    expect(normalizeHostFacts({ cwd: 'C:\\app' })).toEqual({ cwd: 'C:\\app' })
  })

  it('drops a field of the wrong type, an empty string and a half-typed shells record', () => {
    expect(
      normalizeHostFacts({ home: 7, cwd: '', platform: 'win32', shells: { bash: 'yes', powershell: true } }),
    ).toEqual({ platform: 'win32' })
  })

  it('is undefined for a non-record and for a record with nothing usable', () => {
    expect(normalizeHostFacts(undefined)).toBeUndefined()
    expect(normalizeHostFacts('home')).toBeUndefined()
    expect(normalizeHostFacts([])).toBeUndefined()
    expect(normalizeHostFacts({ home: '' })).toBeUndefined()
  })
})

describe('rememberHostFacts', () => {
  it('keeps what an earlier record named when a later one does not name it', () => {
    rememberHostFacts({ home: '/home/u', platform: 'linux' })
    rememberHostFacts({ cwd: '/opt/app' })
    rememberHostFacts(undefined)
    expect(hostFacts()).toEqual({ home: '/home/u', platform: 'linux', cwd: '/opt/app' })
  })
})

describe('the manifest carries hostEnvironment', () => {
  it('normalizes it onto the manifest', () => {
    const manifest = normalizeBrowserHostManifest({
      capabilities: ['fs'],
      hostEnvironment: { home: '/home/u', shells: { bash: true, powershell: false }, bogus: 1 },
    })
    expect(manifest?.hostEnvironment).toEqual({ home: '/home/u', shells: { bash: true, powershell: false } })
  })

  it('leaves it absent for a client that sends none', () => {
    expect(normalizeBrowserHostManifest({ capabilities: ['fs'] })?.hostEnvironment).toBeUndefined()
  })
})

describe('bridge.setPort hands the worker the facts', () => {
  function deliver(message: Record<string, unknown>) {
    const setHostBridgePort = vi.fn(() => {
      // The facts are in place by the time the port is installed.
      seenAtInstall = { ...hostFacts() }
    })
    let seenAtInstall: unknown
    const router = new PortMessageRouter({ setHostBridgePort, runtimeHostSaid: vi.fn() } as never)
    const channel = new MessageChannel()
    router.handle({ postMessage: vi.fn() } as unknown as MessagePort, {
      data: message,
      ports: [channel.port1],
    } as unknown as MessageEvent)
    channel.port1.close()
    channel.port2.close()
    return { setHostBridgePort, seenAtInstall: () => seenAtInstall }
  }

  it('remembers them before the port is installed', () => {
    const { setHostBridgePort, seenAtInstall } = deliver({
      type: 'bridge.setPort',
      hostFacts: { home: '/home/u', nonsense: true },
    })
    expect(setHostBridgePort).toHaveBeenCalledTimes(1)
    expect(seenAtInstall()).toEqual({ home: '/home/u' })
  })

  it('a later port without facts does not erase them', () => {
    deliver({ type: 'bridge.setPort', owner: 'runtime-host', hostFacts: { home: '/home/u' } })
    deliver({ type: 'bridge.setPort' })
    expect(hostFacts().home).toBe('/home/u')
  })
})

describe('home', () => {
  it('comes from the facts with no request, even with no transport', async () => {
    rememberHostFacts({ home: '/home/u' })
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/elsewhere' }))
    expect(await resolveHomeDirViaBridge(transport)).toBe('/home/u')
    expect(await resolveHomeDirViaBridge(undefined)).toBe('/home/u')
    expect(await resolveHomeDirViaBridgeShared(transport)).toBe('/home/u')
    expect(asked).toEqual([])
  })

  it('is asked of the route when the client handed none over', async () => {
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/home/asked' }))
    expect(await resolveHomeDirViaBridge(transport)).toBe('/home/asked')
    expect(asked).toEqual(['fs.userHome'])
  })

  it('waits for a route answer however late it is', async () => {
    vi.useFakeTimers()
    let answer!: (value: unknown) => void
    const transport = {
      request: vi.fn(() => new Promise(resolve => (answer = resolve))),
    } as unknown as BrowserBridgeTransport
    const settled = vi.fn()
    const pending = resolveHomeDirViaBridge(transport).then(settled)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).not.toHaveBeenCalled()
    answer({ ok: true, result: '/home/late' })
    await pending
    expect(settled).toHaveBeenCalledWith('/home/late')
  })
})

describe('cwd', () => {
  it('comes from the facts with no request', async () => {
    rememberHostFacts({ cwd: 'C:\\Users\\u\\AppData\\Local\\Velloc' })
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: 'C:\\elsewhere' }))
    expect(await resolveRuntimeCwd({ initialCwd: '.', bridgeTransport: transport, runtimeConfig })).toBe(
      'C:\\Users\\u\\AppData\\Local\\Velloc',
    )
    expect(asked).toEqual([])
  })

  it('is asked of the route when the client handed none over', async () => {
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/opt/app' }))
    expect(await resolveRuntimeCwd({ initialCwd: '.', bridgeTransport: transport, runtimeConfig })).toBe('/opt/app')
    expect(asked).toEqual(['fs.cwd'])
  })
})

describe('terminal shells', () => {
  const hostWith = (transport: BrowserBridgeTransport) =>
    ({ transport, manifest: { capabilities: ['exec', 'fs'] } }) as unknown as TerminalHost

  it('come from the facts with no request', async () => {
    rememberHostFacts({ platform: 'win32', powershell: 'pwsh', shells: { bash: true, powershell: true } })
    const { transport, asked } = recordingTransport(() => ({ ok: false, error: { code: 'x', message: 'x' } }))
    const withFacts = await probeHostShells(hostWith(transport), () => 'id')
    expect(asked).toEqual([])

    forgetHostFactsForTesting()
    const routes = recordingTransport(route =>
      route.action === 'listShells'
        ? { ok: true, result: { bash: true, powershell: true } }
        : { ok: true, result: { platform: 'win32', powershell: 'pwsh' } },
    )
    const withRoutes = await probeHostShells(hostWith(routes.transport), () => 'id')
    expect(routes.asked).toEqual(['exec.listShells', 'fs.systemInfo'])
    // Both ways name the same shells.
    expect(withFacts).toEqual(withRoutes)
    expect(withFacts.length).toBeGreaterThan(0)
  })

  it('ask only the route whose fact is missing', async () => {
    rememberHostFacts({ shells: { bash: true, powershell: false } })
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: { platform: 'win32' } }))
    await probeHostShells(hostWith(transport), () => 'id')
    expect(asked).toEqual(['fs.systemInfo'])
  })
})

describe('a host that does not serve exec', () => {
  it('offers no bash or PowerShell terminal, whatever shells the facts name', async () => {
    const host = (transport: BrowserBridgeTransport) =>
      ({ transport, manifest: { capabilities: ['fs'] } }) as unknown as TerminalHost
    const answer = () => ({ ok: true, result: { platform: 'win32', powershell: 'pwsh' } })

    const routes = recordingTransport(answer)
    const withRoutes = await probeHostShells(host(routes.transport), () => 'id')
    expect(routes.asked).toEqual(['fs.systemInfo'])

    rememberHostFacts({ platform: 'win32', powershell: 'pwsh', shells: { bash: true, powershell: true } })
    const facts = recordingTransport(answer)
    const withFacts = await probeHostShells(host(facts.transport), () => 'id')
    expect(facts.asked).toEqual([])
    expect(withFacts).toEqual(withRoutes)
  })
})

describe('the other readers', () => {
  it('the fs operations start at the handed-over cwd and ask nothing', () => {
    rememberHostFacts({ cwd: '/opt/app' })
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/elsewhere' }))
    const fs = createBrowserFsOperations({ transport, createRequestId: () => 'id' })
    expect(fs.cwd()).toBe('/opt/app')
    expect(asked).toEqual([])
  })

  it('the fs operations ask fs.cwd when no cwd was handed over', async () => {
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/opt/asked' }))
    const fs = createBrowserFsOperations({ transport, createRequestId: () => 'id' })
    await vi.waitFor(() => expect(fs.cwd()).toBe('/opt/asked'))
    expect(asked).toEqual(['fs.cwd'])
  })

  it('the hub resolves the home from the facts with no host bridge at all', async () => {
    rememberHostFacts({ home: '/home/u' })
    expect(await resolveHostHome({} as never)).toBe('/home/u')
  })

  it('the CLI probe takes the platform from the facts and asks only for the environment', async () => {
    const host = (transport: BrowserBridgeTransport) =>
      ({ transport, manifest: { capabilities: ['fs'], primitives: ['shell.env'] } }) as unknown as TerminalHost
    const answer = (route: Route) =>
      route.action === 'env'
        ? { ok: true, result: { values: { PATH: 'C:\\bin', USERPROFILE: 'C:\\Users\\u' } } }
        : { ok: true, result: { platform: 'win32' } }

    const routes = recordingTransport(answer)
    const withRoutes = await readCliProbeEnv(host(routes.transport), () => 'id')
    expect(routes.asked).toContain('fs.systemInfo')

    rememberHostFacts({ platform: 'win32' })
    const facts = recordingTransport(answer)
    const withFacts = await readCliProbeEnv(host(facts.transport), () => 'id')
    expect(facts.asked).toEqual(['shell.env'])
    expect(withFacts).toEqual(withRoutes)
    expect(withFacts?.platform).toBe('win32')
  })
})

describe('cwd that is not absolute', () => {
  it('is not trusted from the facts; the route is asked', async () => {
    rememberHostFacts({ cwd: 'relative\\dir' })
    const { transport, asked } = recordingTransport(() => ({ ok: true, result: '/opt/app' }))
    expect(await resolveRuntimeCwd({ initialCwd: '.', bridgeTransport: transport, runtimeConfig })).toBe('/opt/app')
    expect(asked).toEqual(['fs.cwd'])
  })
})
