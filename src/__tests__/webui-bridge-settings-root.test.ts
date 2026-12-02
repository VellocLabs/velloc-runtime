import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserBridgeRoute,
  BrowserBridgeTransport,
} from '../browser/bridge/protocol/core'
import {
  __resetFeatureRegistryForTests,
  registerFeature,
} from '../skillLibrary/builtinSkills'
import { wipeSettingsMemos, NEXUS_SETTINGS_FILE_NAME } from '../settings/settingsStore'
import {
  __resetWebUiBridgeRegistryForTests,
  getWebUiBridgeHandler,
  type WebUiBridgeContext,
} from '../browser/worker/webUiBridge'
import {
  __resetBuiltinWebUiBridgeHandlersForTests,
  createProviderHealthStore,
  createRuntimeProvidersHost,
  PROVIDER_HEALTH_FILE_NAME,
  initBuiltinWebUiBridgeHandlers,
} from '../browser/worker/webUiBridge/initBuiltinHandlers'

/**
 * The WebUI settings root: `ctx.homeDir`, else the host's `fs.userHome`. With no home the request is
 * refused (`host_unavailable`), nothing is written, and the next request asks again. The host's `fs.cwd`
 * is never asked.
 */

function makeMemoryFs(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  const fs: Partial<RuntimeFs> = {
    readFile: vi.fn(async (path: string) => {
      const content = files.get(path)
      if (content === undefined) {
        const err = new Error(`ENOENT: ${path}`) as Error & { code?: string }
        err.code = 'ENOENT'
        throw err
      }
      return content
    }),
    writeFile: vi.fn(async (path: string, data: string | Uint8Array) => {
      files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data))
    }),
    mkdir: vi.fn(async () => {}),
  }
  return { fs: fs as RuntimeFs, files }
}

type UserHomeAnswer = string | 'throw' | 'ok-false'

/**
 * A direct bridge answering `fs.userHome` with `answers[n]` on the n-th ask (the last answer repeats),
 * and `fs.cwd` with `/var/work/proj`. Counts both.
 */
function makeDirectBridge(...answers: UserHomeAnswer[]) {
  let userHomeCalls = 0
  let cwdCalls = 0
  const bridge: BrowserBridgeTransport = {
    async request(request) {
      const route = request.route as unknown as BrowserBridgeRoute
      if (route.capability === 'fs' && route.action === 'userHome') {
        const answer = answers[Math.min(userHomeCalls, answers.length - 1)]
        userHomeCalls++
        if (answer === 'throw') throw new Error('transport closed')
        if (answer === 'ok-false') {
          return {
            id: request.id,
            route: request.route,
            ok: false,
            error: { code: 'FS_ERROR', message: 'no home' },
          } as never
        }
        return { id: request.id, route: request.route, ok: true, result: answer } as never
      }
      if (route.capability === 'fs' && route.action === 'cwd') {
        cwdCalls++
        return { id: request.id, route: request.route, ok: true, result: '/var/work/proj' } as never
      }
      throw new Error(`unexpected route ${route.capability}.${route.action}`)
    },
  }
  return {
    bridge,
    getUserHomeCalls: () => userHomeCalls,
    getCwdCalls: () => cwdCalls,
  }
}

function makeRequest(
  action: 'catalog' | 'snapshot' | 'setEnabled',
  payload: unknown = {},
  id = 'req-1',
): BrowserBridgeRequest {
  return {
    id,
    route: {
      namespace: 'nexus',
      capability: 'features',
      action,
    } as unknown as BrowserBridgeRoute,
    payload: payload as never,
  }
}

function makeCtx(fs: RuntimeFs, directBridge: BrowserBridgeTransport | null, homeDir = ''): WebUiBridgeContext {
  return { homeDir, fs, broadcastEvent: vi.fn(), directBridge }
}

beforeEach(() => {
  __resetFeatureRegistryForTests()
  __resetWebUiBridgeRegistryForTests()
  __resetBuiltinWebUiBridgeHandlersForTests()
  wipeSettingsMemos()
  registerFeature({ id: 'a', title: 'A', description: '', default: true })
  initBuiltinWebUiBridgeHandlers()
})

afterEach(() => {
  __resetBuiltinWebUiBridgeHandlersForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Call the `features` handler the way the hub does. */
async function callFeaturesHandler(
  request: BrowserBridgeRequest,
  ctx: WebUiBridgeContext,
): Promise<BrowserBridgeResponse> {
  const handler = getWebUiBridgeHandler('features')
  if (!handler) {
    throw new Error('the features handler is not registered')
  }
  return handler(request, ctx)
}

const settingsAt = (root: string) => `${root}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`

describe('WebUI settings root', () => {
  it('resolves the user home via fs.userHome when ctx.homeDir is empty', async () => {
    const { fs, files } = makeMemoryFs()
    const { bridge, getUserHomeCalls, getCwdCalls } = makeDirectBridge('/home/alice')

    const response = await callFeaturesHandler(
      makeRequest('setEnabled', { patch: { a: false } }),
      makeCtx(fs, bridge),
    )
    expect(response.ok).toBe(true)
    expect(getUserHomeCalls()).toBe(1)
    expect(getCwdCalls()).toBe(0)
    expect(JSON.parse(files.get(settingsAt('/home/alice'))!)).toMatchObject({
      version: 1,
      features: { a: false },
    })
  })

  it.each<[string, UserHomeAnswer]>([
    ['an empty answer', ''],
    ['an error answer', 'ok-false'],
    ['a transport error', 'throw'],
  ])('refuses on %s, writes nothing, and never asks fs.cwd', async (_label, answer) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, files } = makeMemoryFs()
    const { bridge, getCwdCalls } = makeDirectBridge(answer)

    await expect(
      callFeaturesHandler(makeRequest('setEnabled', { patch: { a: false } }), makeCtx(fs, bridge)),
    ).rejects.toMatchObject({ code: 'host_unavailable', retryable: true })
    expect(getCwdCalls()).toBe(0)
    expect(files.size).toBe(0)
  })

  it('does not cache a failed lookup: the next request asks again and finds the home', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, files } = makeMemoryFs()
    // First lookup: both asks fail. Second lookup: the host names the home.
    const { bridge, getUserHomeCalls } = makeDirectBridge('ok-false', 'ok-false', '/home/alice')
    const ctx = makeCtx(fs, bridge)

    await expect(callFeaturesHandler(makeRequest('catalog'), ctx)).rejects.toMatchObject({
      code: 'host_unavailable',
    })
    const response = await callFeaturesHandler(
      makeRequest('setEnabled', { patch: { a: false } }, 'req-2'),
      ctx,
    )
    expect(response.ok).toBe(true)
    expect(getUserHomeCalls()).toBe(3)
    expect(files.get(settingsAt('/home/alice'))).toBeDefined()
    expect(files.get(settingsAt('/var/work/proj'))).toBeUndefined()
  })

  it('waits for a host answer however late it is, and then serves the request from that home', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, files } = makeMemoryFs()
    let userHomeCalls = 0
    let answerHome!: (home: string) => void
    const bridge: BrowserBridgeTransport = {
      request(request) {
        const route = request.route as unknown as BrowserBridgeRoute
        if (route.capability !== 'fs' || route.action !== 'userHome') {
          throw new Error(`unexpected route ${route.capability}.${route.action}`)
        }
        userHomeCalls++
        return new Promise<never>(resolve => {
          answerHome = home => resolve({ id: request.id, route: request.route, ok: true, result: home } as never)
        })
      },
    }
    const ctx = makeCtx(fs, bridge)
    const settled = vi.fn()
    const pending = callFeaturesHandler(makeRequest('setEnabled', { patch: { a: false } }), ctx)
    void pending.then(settled, settled)

    // A minute passes with no answer: the request is still pending, not refused.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(settled).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(userHomeCalls).toBe(1)

    answerHome('/home/late')
    expect((await pending).ok).toBe(true)
    expect(files.get(settingsAt('/home/late'))).toBeDefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a request on a new bridge does not join a lookup still asking the bridge it replaced', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, files } = makeMemoryFs()
    const silent: BrowserBridgeTransport = {
      request: () => new Promise<never>(() => {}),
    }
    const stuck = callFeaturesHandler(makeRequest('catalog'), makeCtx(fs, silent))
    void stuck.catch(() => {})

    const { bridge, getUserHomeCalls } = makeDirectBridge('/home/alice')
    const response = await callFeaturesHandler(
      makeRequest('setEnabled', { patch: { a: false } }, 'req-2'),
      makeCtx(fs, bridge),
    )
    expect(response.ok).toBe(true)
    expect(getUserHomeCalls()).toBe(1)
    expect(files.get(settingsAt('/home/alice'))).toBeDefined()
  })

  it('a lookup whose port was retired is refused uncached, and the next request finds the home', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, files } = makeMemoryFs()
    // Both asks of the first lookup fail with the transport; the next lookup is answered.
    const { bridge, getUserHomeCalls, getCwdCalls } = makeDirectBridge('throw', 'throw', '/home/alice')
    const ctx = makeCtx(fs, bridge)

    await expect(callFeaturesHandler(makeRequest('catalog'), ctx)).rejects.toMatchObject({
      code: 'host_unavailable',
      retryable: true,
    })
    const response = await callFeaturesHandler(makeRequest('setEnabled', { patch: { a: false } }, 'req-2'), ctx)
    expect(response.ok).toBe(true)
    expect(getUserHomeCalls()).toBe(3)
    expect(getCwdCalls()).toBe(0)
    expect(files.get(settingsAt('/home/alice'))).toBeDefined()
  })

  it('caches a found home across requests', async () => {
    const { fs } = makeMemoryFs()
    const { bridge, getUserHomeCalls } = makeDirectBridge('/home/alice')
    const ctx = makeCtx(fs, bridge)

    await callFeaturesHandler(makeRequest('catalog'), ctx)
    await callFeaturesHandler(makeRequest('snapshot'), ctx)
    await callFeaturesHandler(makeRequest('catalog'), ctx)
    expect(getUserHomeCalls()).toBe(1)
  })

  it('prefers ctx.homeDir and asks the host nothing', async () => {
    const { fs, files } = makeMemoryFs()
    const { bridge, getUserHomeCalls, getCwdCalls } = makeDirectBridge('/home/from-bridge')

    await callFeaturesHandler(
      makeRequest('setEnabled', { patch: { a: false } }),
      makeCtx(fs, bridge, '/home/from-env'),
    )
    expect(getUserHomeCalls()).toBe(0)
    expect(getCwdCalls()).toBe(0)
    expect(files.get(settingsAt('/home/from-env'))).toBeDefined()
  })

  it('refuses with no home and no direct bridge, and writes nothing', async () => {
    const { fs, files } = makeMemoryFs()

    await expect(
      callFeaturesHandler(makeRequest('setEnabled', { patch: { a: false } }), makeCtx(fs, null)),
    ).rejects.toMatchObject({ code: 'host_unavailable' })
    expect(files.size).toBe(0)
  })

  it('the runtime providers host refuses with an Error that keeps the reason', async () => {
    const { fs, files } = makeMemoryFs()
    const host = createRuntimeProvidersHost(makeCtx(fs, null))

    const error = await host.writeProviderConfig('p', {} as never).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('user home unknown')
    expect(files.size).toBe(0)
  })

  it('the runtime providers host makes the first provider active unless the write says not to', async () => {
    const { fs, files } = makeMemoryFs()
    const host = createRuntimeProvidersHost(makeCtx(fs, null, '/home/u'))
    const stored = () => JSON.parse([...files.values()].find(text => text.includes('"providers"'))!).providers

    await host.writeProviderConfig('mod.acme.free.ab12', { source: 'mod', modOwner: 'acme@shop' }, { promote: false })
    expect(stored().configs).toHaveProperty(['mod.acme.free.ab12'])
    expect(stored().activeProviderId).toBeUndefined()

    await host.writeProviderConfig('custom-a', { apiKey: '' })
    expect(stored().activeProviderId).toBe('custom-a')
  })

  it('the provider health store keeps its text under the cache directory, and rejects a read with no settings root', async () => {
    const { fs, files } = makeMemoryFs()
    const store = createProviderHealthStore(makeCtx(fs, null, '/home/from-env'))
    expect(await store.read()).toBeUndefined()
    await store.write('{"version":1,"instances":{}}')
    expect([...files.keys()]).toEqual([`/home/from-env/.velloc/cache/${PROVIDER_HEALTH_FILE_NAME}`])
    expect(await store.read()).toBe('{"version":1,"instances":{}}')

    const unreachable = createProviderHealthStore(makeCtx(fs, null))
    await expect(unreachable.read()).rejects.toThrow()
    await expect(unreachable.write('x')).rejects.toThrow()
  })

  it('coalesces concurrent first-time callers into one lookup', async () => {
    let userHomeCalls = 0
    let release: (() => void) | undefined
    const parked = new Promise<void>(resolve => {
      release = resolve
    })
    const bridge: BrowserBridgeTransport = {
      async request(request) {
        const route = request.route as unknown as BrowserBridgeRoute
        if (route.capability === 'fs' && route.action === 'userHome') {
          userHomeCalls++
          await parked
          return { id: request.id, route: request.route, ok: true, result: '/home/alice' } as never
        }
        throw new Error(`unexpected route ${route.capability}.${route.action}`)
      },
    }
    const { fs } = makeMemoryFs()

    const responses = Promise.all(
      ['r1', 'r2', 'r3', 'r4'].map(id => callFeaturesHandler(makeRequest('catalog', {}, id), makeCtx(fs, bridge))),
    )
    await new Promise(r => setTimeout(r, 50))
    expect(userHomeCalls).toBe(1)

    release!()
    const results = await responses
    expect(results.every(r => r.ok)).toBe(true)
    expect(userHomeCalls).toBe(1)
  })
})
