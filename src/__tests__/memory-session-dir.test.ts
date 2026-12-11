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
import { wipeSettingsMemos } from '../settings/settingsStore'

/**
 * The memory dialog's session directory follows the environment the engine runs
 * with (`VELLOC_MEMORY_PIN_DIR` / `VELLOC_MEMORY_ROOT`), not the default layout, so
 * it lists the folder the engine actually writes. The SharedWorker has no env of
 * its own: the published host environment is its only source.
 */

const HOME = '/home/u'
const PROJECT = '/work/proj'

function makeFs(files: Record<string, string> = {}): RuntimeFs {
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  return {
    readFile: vi.fn(async (path: string) => {
      const content = files[path]
      if (content === undefined) throw missing()
      return content
    }),
    readdir: vi.fn(async () => []),
    stat: vi.fn(async () => {
      throw missing()
    }),
    writeFile: vi.fn(async () => {}),
  } as unknown as RuntimeFs
}

function makeRequest(action: string, payload: Record<string, unknown>): BrowserBridgeRequest {
  return {
    id: 'req-1',
    route: {
      namespace: 'nexus',
      capability: 'memory',
      action,
    } as unknown as BrowserBridgeRoute,
    payload: payload as never,
  }
}

function makeCtx(fs: RuntimeFs): WebUiBridgeContext {
  return { homeDir: HOME, fs, broadcastEvent: vi.fn(), directBridge: null }
}

function mockHostEnv(
  env: Record<string, string>,
  options: { projectRoot?: string; cwd?: string } = {},
): void {
  const projectRoot = 'projectRoot' in options ? options.projectRoot : PROJECT
  vi.spyOn(sessionManager, 'getActiveSessionManager').mockReturnValue({
    getSessionProjectRoot: () => projectRoot,
    getSessionCwd: () => options.cwd,
    getKnownSessionProjectRoots: () => (projectRoot ? [projectRoot] : []),
    getHostEnvironmentEnv: () => env,
  } as never)
}

async function callMemory(
  fs: RuntimeFs,
  action: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const handler = getWebUiBridgeHandler('memory')
  if (!handler) throw new Error('the memory handler is not registered')
  const response = await handler(makeRequest(action, payload), makeCtx(fs))
  const failed = response as BrowserBridgeResponse & { error?: { message?: string } }
  expect(response.ok, failed.error?.message).toBe(true)
  return (response as BrowserBridgeResponse & { result: Record<string, unknown> }).result
}

async function sessionDir(fs: RuntimeFs): Promise<string | null> {
  const result = await callMemory(fs, 'sessionMemory', { sessionId: 's1' })
  return (result.dir as string | null) ?? null
}

beforeEach(() => {
  wipeSettingsMemos()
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

  it('still resolves a pinned dir for a session with no project root', async () => {
    mockHostEnv({ VELLOC_MEMORY_PIN_DIR: '/var/lib/memory' }, { projectRoot: undefined, cwd: '/sandbox' })
    expect(await sessionDir(makeFs())).toBe('/var/lib/memory/')
  })

  it('leaves an unbound session with no env root or override without a directory', async () => {
    mockHostEnv({}, { projectRoot: undefined, cwd: '/sandbox' })
    expect(await sessionDir(makeFs())).toBeNull()
  })

  it('follows a user autoMemoryDirectory for an unbound session', async () => {
    mockHostEnv({}, { projectRoot: undefined, cwd: '/sandbox' })
    const custom = '/home/u/custom-mem'
    const fs = makeFs({
      [`${HOME}/.velloc/settings.json`]: JSON.stringify({ version: 1, autoMemoryDirectory: custom }),
    })
    expect(await sessionDir(fs)).toBe(`${custom}/`)
  })

  it('follows a project localSettings autoMemoryDirectory in the dir, list and write gate', async () => {
    mockHostEnv({})
    const custom = '/work/proj/custom-mem'
    const fs = makeFs({
      [`${PROJECT}/.velloc/settings.local.json`]: JSON.stringify({ version: 1, autoMemoryDirectory: custom }),
    })
    vi.mocked(fs.readdir as unknown as (path: string) => Promise<unknown[]>).mockImplementation(async (path: string) =>
      path.replace(/[\\/]+$/, '') === custom
        ? [{ name: 'MEMORY.md', isFile: () => true, isDirectory: () => false }]
        : [],
    )
    expect(await sessionDir(fs)).toBe(`${custom}/`)
    const listed = await callMemory(fs, 'list', {})
    expect((listed.projects as Array<{ dir: string }>).map(project => project.dir)).toContain(`${custom}/`)
    const written = await callMemory(fs, 'writeMemoryFile', { dir: custom, name: 'MEMORY.md', content: '# Memory\n' })
    expect(written.ok).toBe(true)
  })

  it('lists and admits the pinned dir for the settings page', async () => {
    mockHostEnv({ VELLOC_MEMORY_PIN_DIR: '/var/lib/memory' })
    const fs = makeFs()
    vi.mocked(fs.readdir as unknown as (path: string) => Promise<unknown[]>).mockImplementation(async (path: string) =>
      path.replace(/[\\/]+$/, '') === '/var/lib/memory'
        ? [{ name: 'MEMORY.md', isFile: () => true, isDirectory: () => false }]
        : [],
    )
    const listed = await callMemory(fs, 'list', {})
    expect((listed.projects as Array<{ dir: string }>).map(project => project.dir)).toContain('/var/lib/memory/')
    const written = await callMemory(fs, 'writeMemoryFile', { dir: '/var/lib/memory', name: 'MEMORY.md', content: '# Memory\n' })
    expect(written.ok).toBe(true)
  })
})
