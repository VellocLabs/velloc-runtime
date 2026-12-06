import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInitialBrowserAppState } from '../browser/runtime/AgentRuntimeState'
import { forgetHostFactsForTesting, normalizeHostFacts, rememberHostFacts } from '../browser/bridge/hostFacts'
import { applyPermissionRulesBySource } from '../permissions/seedPermissionContext'
import { policyForbidsPlugin } from '../pluginHost/policy'
import {
  layerFilePath,
  loadEffectiveSettings,
  loadPermissionSettingsBySource,
  readLayer,
  wipeSettingsMemos,
} from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

// The managed layer (F-13 5-3): read only from the folder the host names as
// admin-only, ranked above every other file, and "no such layer" when that
// folder holds no file.

const HOME = '/home/u'
const USER_FILE = `${HOME}/.velloc/settings.json`
const MANAGED = 'C:/ProgramData/Velloc'
const MANAGED_FILE = `${MANAGED}/managed-settings.json`

function fsError(code: string): Error {
  const error = new Error(`FS_ERROR: ${code}`) as Error & { bridgeCode: string; code: string }
  error.bridgeCode = 'FS_ERROR'
  error.code = code
  return error
}

/** An fs serving `files`; a value that is an Error is thrown; other paths are absent. */
function filesFs(files: Record<string, string | Error>) {
  const reads: string[] = []
  const fs = {
    async readFile(path: string) {
      reads.push(path)
      const entry = files[path]
      if (entry === undefined) throw fsError('ENOENT')
      if (entry instanceof Error) throw entry
      return entry
    },
  } as unknown as RuntimeFs
  return { fs, reads }
}

const settingsText = (body: Record<string, unknown>): string => JSON.stringify({ version: 1, ...body })

afterEach(() => {
  wipeSettingsMemos()
  forgetHostFactsForTesting()
  vi.restoreAllMocks()
})

describe('where the managed layer is read from', () => {
  it('is the file in the folder the host names', () => {
    rememberHostFacts({ managedSettingsDir: MANAGED })
    expect(layerFilePath('policySettings', { homeDir: HOME })).toBe(MANAGED_FILE)
  })

  it('is nowhere when the host names no folder: the user file is never read as managed', async () => {
    const { fs, reads } = filesFs({ [USER_FILE]: settingsText({ enabledPlugins: { p: false } }) })
    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME }, fs)
    expect(bySource.map(entry => entry.source)).toEqual(['userSettings'])
    expect((await readLayer('policySettings', { homeDir: HOME }, fs)).source).toBe('default')
    expect(await policyForbidsPlugin({ homeDir: HOME }, fs, 'p')).toBe(false)
    expect(reads.every(path => path === USER_FILE)).toBe(true)
  })

  it('an empty folder in the context overrides the host', async () => {
    rememberHostFacts({ managedSettingsDir: MANAGED })
    const { fs, reads } = filesFs({ [MANAGED_FILE]: settingsText({ permissions: { deny: ['Bash'] } }) })
    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME, managedDir: '' }, fs)
    expect(bySource.map(entry => entry.source)).toEqual(['userSettings'])
    expect(reads).not.toContain(MANAGED_FILE)
  })

  it('the reserved command-line slot reads nothing', async () => {
    const { fs, reads } = filesFs({ [USER_FILE]: settingsText({ permissions: { allow: ['Bash'] } }) })
    expect((await readLayer('flagSettings', { homeDir: HOME }, fs)).source).toBe('default')
    expect(reads).toEqual([])
  })
})

describe('the managed layer outranks the others', () => {
  it('its rules arrive last, under their own source, and its scalars win the merge', async () => {
    rememberHostFacts({ managedSettingsDir: MANAGED })
    const { fs } = filesFs({
      [USER_FILE]: settingsText({ permissions: { defaultMode: 'bypassPermissions', allow: ['Read'] } }),
      [MANAGED_FILE]: settingsText({ permissions: { defaultMode: 'default', deny: ['WebFetch'] } }),
    })

    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME }, fs)
    expect(bySource).toEqual([
      { source: 'userSettings', permissions: { defaultMode: 'bypassPermissions', allow: ['Read'] } },
      { source: 'policySettings', permissions: { defaultMode: 'default', deny: ['WebFetch'] } },
    ])
    const { settings, sources } = await loadEffectiveSettings({ homeDir: HOME }, fs)
    expect(sources).toEqual(['userSettings', 'policySettings'])
    expect(settings.permissions?.defaultMode).toBe('default')

    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, bySource)
    expect(rules.mode).toBe('default')
    expect(rules.denyRuleBook).toEqual({ policySettings: ['WebFetch'] })
    expect(rules.allowRuleBook).toEqual({ userSettings: ['Read'] })
  })

  it('its kill switch turns bypass off for every other source', async () => {
    const { fs } = filesFs({
      [USER_FILE]: settingsText({ permissions: { defaultMode: 'bypassPermissions' } }),
      [MANAGED_FILE]: settingsText({ permissions: { disableBypassPermissionsMode: 'disable' } }),
    })
    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME, managedDir: MANAGED }, fs)
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, bySource)
    expect(rules.bypassPermissionsModeDisabled).toBe(true)
    expect(rules.mode).toBe('default')
  })
})

describe('a managed folder without a readable file', () => {
  it('holding no file is no layer, not an unread one: bypass stays and allow rules count', async () => {
    const { fs } = filesFs({
      [USER_FILE]: settingsText({ permissions: { defaultMode: 'bypassPermissions', allow: ['Read'] } }),
    })
    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME, managedDir: MANAGED }, fs)
    expect(bySource.find(entry => entry.source === 'policySettings')).toEqual({
      source: 'policySettings',
      permissions: undefined,
    })
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, bySource)
    expect(rules.mode).toBe('bypassPermissions')
    expect(rules.bypassPermissionsModeDisabled).toBeUndefined()
    expect(rules.unreadSettings).toBeUndefined()
    expect(rules.allowRuleBook).toEqual({ userSettings: ['Read'] })
  })

  it('a file it cannot read is unread: bypass off and no allow rule from any source', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = filesFs({
      [USER_FILE]: settingsText({ permissions: { defaultMode: 'bypassPermissions', allow: ['Read'] } }),
      [MANAGED_FILE]: fsError('EACCES'),
    })
    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME, managedDir: MANAGED }, fs)
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, bySource)
    expect(rules.bypassPermissionsModeDisabled).toBe(true)
    expect(rules.mode).toBe('default')
    expect(rules.unreadSettings).toEqual([{ path: MANAGED_FILE, reason: 'access' }])
    expect(rules.allowRuleBook).toEqual({})
  })
})

describe('the host fact', () => {
  it('keeps an absolute managed folder and drops a relative one', () => {
    expect(normalizeHostFacts({ managedSettingsDir: MANAGED })).toEqual({ managedSettingsDir: MANAGED })
    expect(normalizeHostFacts({ managedSettingsDir: 'Velloc' })).toBeUndefined()
    expect(normalizeHostFacts({ managedSettingsDir: 3 })).toBeUndefined()
  })

  it('plugin policy reads the managed file', async () => {
    const { fs } = filesFs({ [MANAGED_FILE]: settingsText({ enabledPlugins: { p: false } }) })
    expect(await policyForbidsPlugin({ homeDir: HOME, managedDir: MANAGED }, fs, 'p')).toBe(true)
  })
})
