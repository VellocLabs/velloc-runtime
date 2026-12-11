import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserBridgeRoute,
} from '../browser/bridge/protocol'
import {
  __resetWebUiBridgeRegistryForTests,
  getWebUiBridgeHandler,
  type WebUiBridgeContext,
} from '../browser/worker/webUiBridge'
import {
  __resetBuiltinWebUiBridgeHandlersForTests,
  initBuiltinWebUiBridgeHandlers,
} from '../browser/worker/webUiBridge/initBuiltinHandlers'
import * as sessionManager from '../browser/worker/SharedWorkerSessionManager'

/**
 * The memory dialog's session directory follows the environment the engine runs
 * with (`VELLOC_MEMORY_PIN_DIR` / `VELLOC_MEMORY_ROOT`), not the default layout, so
 * it lists the folder the engine actually writes. The SharedWorker has no env of
 * its own: the published host environment is its only source.
 */

const HOME = '/home/u'
const PROJECT = '/work/proj'

function makeFs(): RuntimeFs {
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  return {
    readFile: vi.fn(async () => {
      throw missing()
    }),
    readdir: vi.fn(async () => []),
    stat: vi.fn(async () => {
      throw missing()
    }),
  } as unknown as RuntimeFs
}

function makeRequest(payload: Record<string, unknown>): BrowserBridgeRequest {
  return {
    id: 'req-1',
    route: {
      namespace: 'nexus',
      capability: 'memory',
      action: 'sessionMemory',
    } as unknown as BrowserBridgeRoute,
    payload: payload as never,
  }
}

function makeCtx(fs: RuntimeFs): WebUiBridgeContext {
  return { homeDir: HOME, fs, broadcastEvent: vi.fn(), directBridge: null }
}

function mockHostEnv(env: Record<string, string>): void {
  vi.spyOn(sessionManager, 'getActiveSessionManager').mockReturnValue({
    getSessionProjectRoot: () => PROJECT,
    getHostEnvironmentEnv: () => env,
  } as never)
}

async function sessionDir(fs: RuntimeFs): Promise<string | null> {
  const handler = getWebUiBridgeHandler('memory')
  if (!handler) throw new Error('the memory handler is not registered')
  const response = await handler(makeRequest({ sessionId: 's1' }), makeCtx(fs))
  expect(response.ok).toBe(true)
  const result = (response as BrowserBridgeResponse & { result?: { dir: string | null } }).result
  return result?.dir ?? null
}

beforeEach(() => {
  __resetWebUiBridgeRegistryForTests()
  __resetBuiltinWebUiBridgeHandlersForTests()
  initBuiltinWebUiBridgeHandlers()
})

afterEach(() => {
  __resetBuiltinWebUiBridgeHandlersForTests()
  vi.restoreAllMocks()
})

describe('memory session dir', () => {
  it('uses VELLOC_MEMORY_PIN_DIR from the published host environment', async () => {
    mockHostEnv({ VELLOC_MEMORY_PIN_DIR: '/var/lib/memory' })
    expect(await sessionDir(makeFs())).toBe('/var/lib/memory/')
  })

  it('uses VELLOC_MEMORY_ROOT, keyed by the project', async () => {
    mockHostEnv({ VELLOC_MEMORY_ROOT: '/remote' })
    expect(await sessionDir(makeFs())).toBe('/remote/projects/work-proj/memory/')
  })
})
