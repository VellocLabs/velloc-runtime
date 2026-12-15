import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type { BrowserBridgeRequest, BrowserBridgeRoute, ShellGuardValues } from '../browser/bridge/protocol'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import {
  handleShellGuardBridgeRequest,
  shellGuardHandlers,
  type ShellGuardAdapterContext,
} from '../browser/bridge/adapter/shellGuardBridgeAdapter'
import { GUARD_ECOSYSTEMS } from '../shellGuard/guardDefaults'

/** The `shellGuard` capability (F-45 G21, G22, G31): the user layer's section and the default folders. */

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

const HOME = '/home/test'
const SETTINGS_PATH = `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`
const ENV = {
  USERPROFILE: 'C:\\Users\\ada',
  LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local',
  APPDATA: 'C:\\Users\\ada\\AppData\\Roaming',
  TEMP: 'C:\\Users\\ada\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\ada\\AppData\\Local\\Temp',
}

function context(fs: RuntimeFs, extra: Partial<ShellGuardAdapterContext> = {}): ShellGuardAdapterContext {
  return { homeDir: HOME, fs, environment: () => ENV, ...extra }
}

function stored(files: Map<string, string>): Record<string, unknown> {
  return JSON.parse(files.get(SETTINGS_PATH) ?? '{}') as Record<string, unknown>
}

function group(values: ShellGuardValues, ecosystem: string) {
  return values.defaults.find(entry => entry.ecosystem === ecosystem)
}

beforeEach(() => {
  wipeSettingsMemos()
})

describe('shellGuardHandlers.snapshot', () => {
  it('answers the defaults with no settings file: on, no folders of the user, every ecosystem on', async () => {
    const { fs } = makeMemoryFs()
    const { values } = await shellGuardHandlers.snapshot(context(fs))
    expect(values.enabled).toBe(true)
    expect(values.allowWrite).toEqual([])
    expect(values.defaults.map(entry => entry.ecosystem)).toEqual([...GUARD_ECOSYSTEMS])
    expect(values.defaults.every(entry => entry.on)).toBe(true)
    // TEMP and TMP name one folder: listed once.
    expect(group(values, 'temp')?.folders).toEqual(['C:\\Users\\ada\\AppData\\Local\\Temp'])
    expect(group(values, 'node')?.folders).toContain('C:\\Users\\ada\\AppData\\Local\\npm-cache')
  })

  it('lists the default a call uses, not a host variable the shell does not inherit', async () => {
    const { fs } = makeMemoryFs()
    const environment = () => ({ ...ENV, npm_config_cache: 'D:\\npm\\cache' })
    const { values } = await shellGuardHandlers.snapshot(context(fs, { environment }))
    expect(group(values, 'node')?.folders).toContain('C:\\Users\\ada\\AppData\\Local\\npm-cache')
    expect(group(values, 'node')?.folders).not.toContain('D:\\npm\\cache')
  })

  it('lists no folders where the environment names no base folder', async () => {
    const { fs } = makeMemoryFs()
    const { values } = await shellGuardHandlers.snapshot(context(fs, { environment: () => ({}) }))
    expect(values.defaults.every(entry => entry.folders.length === 0)).toBe(true)
  })

  it('reads the stored section; a switched-off ecosystem keeps its folders listed', async () => {
    const { fs } = makeMemoryFs({
      [SETTINGS_PATH]: JSON.stringify({
        version: 1,
        shellGuard: { enabled: false, allowWrite: ['D:\\builds'], defaults: { node: false } },
      }),
    })
    const { values } = await shellGuardHandlers.snapshot(context(fs))
    expect(values.enabled).toBe(false)
    expect(values.allowWrite).toEqual(['D:\\builds'])
    expect(group(values, 'node')?.on).toBe(false)
    expect(group(values, 'node')?.folders.length).toBeGreaterThan(0)
    expect(group(values, 'python')?.on).toBe(true)
  })

  it('lists only the stored folders a call can use, each once, so the next save of the list succeeds', async () => {
    const { fs, files } = makeMemoryFs({
      [SETTINGS_PATH]: JSON.stringify({
        version: 1,
        shellGuard: { allowWrite: ['builds', 'D:\\x', 'd:/X/', ' E:\\y '], defaults: { node: true, go: false } },
      }),
    })
    const { values } = await shellGuardHandlers.snapshot(context(fs))
    expect(values.allowWrite).toEqual(['D:\\x', 'E:\\y'])
    expect(group(values, 'node')?.on).toBe(true)
    await shellGuardHandlers.setField({ patch: { allowWrite: [...values.allowWrite, 'F:\\z'] } }, context(fs))
    await shellGuardHandlers.setField({ patch: { defaults: { python: false } } }, context(fs))
    expect(stored(files).shellGuard).toEqual({
      allowWrite: ['D:\\x', 'E:\\y', 'F:\\z'],
      defaults: { go: false, python: false },
    })
  })

  it('reads the user settings file only', async () => {
    const { fs } = makeMemoryFs()
    await shellGuardHandlers.snapshot(context(fs))
    const read = (fs.readFile as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0])
    expect(read.length).toBeGreaterThan(0)
    expect(new Set(read)).toEqual(new Set([SETTINGS_PATH]))
  })
})

describe('shellGuardHandlers.setField', () => {
  it('writes a sparse section and keeps every other section', async () => {
    const { fs, files } = makeMemoryFs({
      [SETTINGS_PATH]: JSON.stringify({ version: 1, profile: { callName: 'Ada' } }),
    })
    const result = await shellGuardHandlers.setField({ patch: { enabled: false } }, context(fs))
    expect(result.values.enabled).toBe(false)
    expect(stored(files)).toMatchObject({ profile: { callName: 'Ada' }, shellGuard: { enabled: false } })
    // On is the default: turning it back on removes the field, and the empty section with it.
    await shellGuardHandlers.setField({ patch: { enabled: true } }, context(fs))
    expect(stored(files).shellGuard).toBeUndefined()
    expect(stored(files).profile).toEqual({ callName: 'Ada' })
  })

  it('replaces the allowed folders, trimmed, and clears them with an empty list or null', async () => {
    const { fs, files } = makeMemoryFs()
    const result = await shellGuardHandlers.setField(
      { patch: { allowWrite: ['  D:\\builds ', '\\\\server\\share\\out', 'C:\\work\\*\\cache'] } },
      context(fs),
    )
    expect(result.values.allowWrite).toEqual(['D:\\builds', '\\\\server\\share\\out', 'C:\\work\\*\\cache'])
    expect(stored(files).shellGuard).toEqual({
      allowWrite: ['D:\\builds', '\\\\server\\share\\out', 'C:\\work\\*\\cache'],
    })
    await shellGuardHandlers.setField({ patch: { allowWrite: [] } }, context(fs))
    expect(stored(files).shellGuard).toBeUndefined()
    await shellGuardHandlers.setField({ patch: { allowWrite: ['D:\\x'] } }, context(fs))
    await shellGuardHandlers.setField({ patch: { allowWrite: null } }, context(fs))
    expect(stored(files).shellGuard).toBeUndefined()
  })

  it('switches an ecosystem off and back on, leaving the others as they were', async () => {
    const { fs, files } = makeMemoryFs()
    await shellGuardHandlers.setField({ patch: { defaults: { node: false, python: false } } }, context(fs))
    expect(stored(files).shellGuard).toEqual({ defaults: { node: false, python: false } })
    const result = await shellGuardHandlers.setField({ patch: { defaults: { node: true } } }, context(fs))
    expect(stored(files).shellGuard).toEqual({ defaults: { python: false } })
    expect(group(result.values, 'node')?.on).toBe(true)
    expect(group(result.values, 'python')?.on).toBe(false)
  })

  it('broadcasts the values after a write', async () => {
    const { fs } = makeMemoryFs()
    const broadcastChanged = vi.fn()
    const result = await shellGuardHandlers.setField({ patch: { enabled: false } }, context(fs, { broadcastChanged }))
    expect(broadcastChanged).toHaveBeenCalledWith({ values: result.values })
  })
})

describe('handleShellGuardBridgeRequest', () => {
  function request(action: string, payload: unknown = {}): BrowserBridgeRequest {
    return {
      id: 'req-1',
      route: { namespace: 'nexus', capability: 'shellGuard', action } as unknown as BrowserBridgeRoute,
      payload: payload as never,
    }
  }

  it('routes snapshot to an ok envelope', async () => {
    const { fs } = makeMemoryFs()
    const response = await handleShellGuardBridgeRequest(request('snapshot'), context(fs))
    expect(response.ok).toBe(true)
  })

  it.each([
    ['a relative folder', { allowWrite: ['builds'] }],
    ['a folder with ..', { allowWrite: ['C:\\work\\..\\Windows'] }],
    ['a wildcard drive', { allowWrite: ['*:\\cache'] }],
    ['a share with no share name', { allowWrite: ['\\\\server'] }],
    ['a list that is not a list', { allowWrite: 'D:\\builds' }],
    ['more than 256 folders', { allowWrite: Array.from({ length: 257 }, (_, i) => `D:\\f${i}`) }],
    ['an unknown ecosystem', { defaults: { cobol: false } }],
    ['a switch that is not a boolean', { defaults: { node: 'off' } }],
    ['an enabled that is not a boolean', { enabled: 'no' }],
    ['one folder listed twice', { allowWrite: ['D:\\Builds\\', 'd:/builds'] }],
    ['a misspelt field', { allowwrite: ['D:\\builds'] }],
    ['a patch that is a list', ['D:\\builds']],
    ['a patch that is null', null],
  ])('refuses %s and writes nothing', async (_name, patch) => {
    const before = JSON.stringify({ version: 1, shellGuard: { allowWrite: ['D:\\keep'] } })
    const { fs, files } = makeMemoryFs({ [SETTINGS_PATH]: before })
    const broadcastChanged = vi.fn()
    const response = await handleShellGuardBridgeRequest(request('setField', { patch }), context(fs, { broadcastChanged }))
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('invalid_payload')
    expect(files.get(SETTINGS_PATH)).toBe(before)
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(broadcastChanged).not.toHaveBeenCalled()
  })

  it('answers unknown_action for an action it does not serve', async () => {
    const { fs } = makeMemoryFs()
    const response = await handleShellGuardBridgeRequest(request('setPath'), context(fs))
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('unknown_action')
  })
})
