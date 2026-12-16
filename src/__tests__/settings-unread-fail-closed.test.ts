import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInitialBrowserAppState } from '../browser/runtime/AgentRuntimeState'
import { buildSettingsPromptSuffix } from '../browser/runtime/sessionSettingsOverlays'
import { resolveSessionDisplayState } from '../browser/worker/sessionDisplayState'
import {
  applyPermissionRulesBySource,
  permissionSettingsUnknown,
  type PermissionSettingsBySource,
} from '../permissions/seedPermissionContext'
import { loadPermissionSettingsBySource, wipeSettingsMemos } from '../settings/settingsStore'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

// A settings file whose content is unknown never reads as "no rules": the
// read waits for a file that has not answered, and a file that cannot be read
// turns bypass off and is named to the person.

const HOME = '/home/u'
const USER_FILE = `${HOME}/.velloc/settings.json`
const PROJECT = '/work/app'
const PROJECT_FILE = `${PROJECT}/.velloc/settings.json`
const A_LONG_WAIT_MS = 10 * 60_000

function bridgeError(bridgeCode: string, message: string, code?: string): Error {
  const error = new Error(`${bridgeCode}: ${message}`) as Error & { bridgeCode: string; code?: string }
  error.bridgeCode = bridgeCode
  if (code) error.code = code
  return error
}

/** An fs answering each path from its own script (the last entry repeats); other paths are absent. */
function scriptedFs(scripts: Record<string, Array<string | Error>>) {
  const reads: Record<string, number> = {}
  const fs = {
    async readFile(path: string) {
      const script = scripts[path]
      if (!script) throw bridgeError('FS_ERROR', 'gone', 'ENOENT')
      const n = reads[path] ?? 0
      reads[path] = n + 1
      const next = script[Math.min(n, script.length - 1)]!
      if (next instanceof Error) throw next
      return next
    },
  } as unknown as RuntimeFs
  return { fs, reads }
}

const settingsText = (permissions: unknown): string => JSON.stringify({ version: 1, permissions })

afterEach(() => {
  wipeSettingsMemos()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the permission settings read', () => {
  it('waits for a file that answers long after the session started', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = scriptedFs({
      [USER_FILE]: [
        ...Array.from({ length: 200 }, () => bridgeError('bridge_timeout', 'no answer')),
        settingsText({ deny: ['Bash(rm:*)'], disableBypassPermissionsMode: 'disable' }),
      ],
    })

    let settled: PermissionSettingsBySource | null = null
    void loadPermissionSettingsBySource({ homeDir: HOME }, fs).then(value => {
      settled = value
    })
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(settled).toBeNull()

    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(settled).toEqual([
      {
        source: 'userSettings',
        permissions: { deny: ['Bash(rm:*)'], disableBypassPermissionsMode: 'disable' },
      },
    ])
  })

  it('reads again after the port it asked was replaced', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, reads } = scriptedFs({
      [USER_FILE]: [bridgeError('transport_disposed', 'port replaced'), settingsText({ ask: ['Write'] })],
    })

    const loading = loadPermissionSettingsBySource({ homeDir: HOME }, fs)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(await loading).toEqual([{ source: 'userSettings', permissions: { ask: ['Write'] } }])
    expect(reads[USER_FILE]).toBe(2)
  })

  it('marks a file it cannot read as unread, with its path and cause, and keeps the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = scriptedFs({
      [USER_FILE]: [bridgeError('FS_ERROR', 'denied', 'EACCES')],
      [PROJECT_FILE]: [settingsText({ allow: ['Read'] })],
      [`${PROJECT}/.velloc/settings.local.json`]: ['{ not json'],
    })

    const bySource = await loadPermissionSettingsBySource({ homeDir: HOME, projectRoot: PROJECT }, fs)

    expect(bySource.map(entry => [entry.source, entry.permissions, entry.unread?.kind])).toEqual([
      ['userSettings', undefined, 'permanent'],
      ['projectSettings', { allow: ['Read'] }, undefined],
      ['localSettings', undefined, 'permanent'],
    ])
    expect(bySource[0]!.unread).toMatchObject({ path: USER_FILE, reason: 'access' })
    expect(bySource[2]!.unread).toMatchObject({ reason: 'malformed' })
  })
})

describe('a repaired settings file', () => {
  it('is read by the next session: a file that gave no content is not remembered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = scriptedFs({ [USER_FILE]: ['{ not json', settingsText({ deny: ['Bash(rm:*)'] })] })

    const first = await loadPermissionSettingsBySource({ homeDir: HOME }, fs)
    expect(first[0]!.unread).toMatchObject({ reason: 'malformed' })

    const second = await loadPermissionSettingsBySource({ homeDir: HOME }, fs)
    expect(second).toEqual([{ source: 'userSettings', permissions: { deny: ['Bash(rm:*)'] } }])
  })
})

describe('seeding with a settings file that could not be read', () => {
  const unreadUser: PermissionSettingsBySource = [
    {
      source: 'userSettings',
      permissions: undefined,
      unread: { kind: 'permanent', path: USER_FILE, reason: 'access', detail: 'EACCES' },
    },
    {
      source: 'projectSettings',
      permissions: { defaultMode: 'bypassPermissions', deny: ['Bash(rm:*)'], ask: ['WebFetch'], allow: ['Bash(ls:*)'] },
    },
  ]

  it('turns bypass off, refuses a bypass default, records the file, applies the deny and ask rules it read and no allow rule', () => {
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, unreadUser)

    expect(rules.bypassPermissionsModeDisabled).toBe(true)
    expect(rules.mode).toBe('default')
    expect(rules.unreadSettings).toEqual([{ path: USER_FILE, reason: 'access', user: true }])
    expect(rules.denyRuleBook).toEqual({ projectSettings: ['Bash(rm:*)'] })
    expect(rules.askRuleBook).toEqual({ projectSettings: ['WebFetch'] })
    expect(rules.allowRuleBook).toEqual({})
    expect(rules.ruleLists).toEqual({ allow: [], deny: ['Bash(rm:*)'], ask: ['WebFetch'] })
  })

  it('leaves a session whose settings all read as it was', () => {
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, [
      { source: 'userSettings', permissions: { defaultMode: 'bypassPermissions' } },
    ])

    expect(rules.mode).toBe('bypassPermissions')
    expect(rules.bypassPermissionsModeDisabled).toBeUndefined()
    expect(rules.unreadSettings).toBeUndefined()
  })

  it('a wait that ended without an answer is told as not read yet', () => {
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, [
      {
        source: 'userSettings',
        permissions: undefined,
        unread: { kind: 'transient', path: USER_FILE, code: 'bridge_timeout' },
      },
    ])

    expect(rules.bypassPermissionsModeDisabled).toBe(true)
    expect(rules.unreadSettings).toEqual([{ path: USER_FILE, reason: 'unavailable', user: true }])
  })

  it('names a file once when two sources resolve to it', () => {
    const unread = { kind: 'permanent' as const, path: USER_FILE, reason: 'malformed' as const, detail: 'x' }
    const rules = applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, [
      { source: 'userSettings', permissions: undefined, unread },
      { source: 'projectSettings', permissions: undefined, unread },
    ])

    expect(rules.unreadSettings).toEqual([{ path: USER_FILE, reason: 'malformed', user: true }])
  })

  it('a wait ends with the scope that started it', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs, reads } = scriptedFs({ [USER_FILE]: [bridgeError('bridge_timeout', 'no answer')] })
    const scope = new AbortController()

    const loading = loadPermissionSettingsBySource({ homeDir: HOME }, fs, { signal: scope.signal })
    await vi.advanceTimersByTimeAsync(60_000)
    scope.abort()
    await vi.advanceTimersByTimeAsync(0)

    const bySource = await loading
    expect(bySource[0]!.unread).toEqual({ kind: 'transient', path: USER_FILE, code: 'bridge_timeout' })
    const readsAtAbort = reads[USER_FILE]
    await vi.advanceTimersByTimeAsync(A_LONG_WAIT_MS)
    expect(reads[USER_FILE]).toBe(readsAtAbort)
  })

  it('a read that itself failed seeds as one unread file, not as nothing', () => {
    const rules = applyPermissionRulesBySource(
      createInitialBrowserAppState().permissionRules,
      permissionSettingsUnknown('/home/user', new Error('no home')),
    )

    expect(rules.bypassPermissionsModeDisabled).toBe(true)
    expect(rules.unreadSettings).toEqual([{ path: '/home/user/.velloc/settings.json', reason: 'io', user: true }])
    const noHome = applyPermissionRulesBySource(
      createInitialBrowserAppState().permissionRules,
      permissionSettingsUnknown('', new Error('no home')),
    )
    expect(noHome.unreadSettings).toEqual([{ path: 'settings.json', reason: 'io', user: true }])
  })

  it('the runtime seeds it before the engine starts, even when the prompt overlays cannot be read', async () => {
    let state = createInitialBrowserAppState()
    await buildSettingsPromptSuffix({
      coreState: {
        options: {},
        getAppState: () => state,
        setAppState: updater => {
          state = updater(state)
        },
      },
      settingsHome: () => {
        throw new Error('no home')
      },
      installedFs: scriptedFs({}).fs,
      permissionSettings: Promise.resolve(unreadUser),
    })

    expect(state.permissionRules.bypassPermissionsModeDisabled).toBe(true)
    expect(state.permissionRules.unreadSettings).toEqual([{ path: USER_FILE, reason: 'access', user: true }])
  })

  it('a block that cannot be applied opens the session with bypass off, not unseeded', async () => {
    let state = createInitialBrowserAppState()
    await buildSettingsPromptSuffix({
      coreState: {
        options: {},
        getAppState: () => state,
        setAppState: updater => {
          state = updater(state)
        },
      },
      settingsHome: () => HOME,
      installedFs: scriptedFs({}).fs,
      permissionSettings: Promise.resolve([
        { source: 'userSettings', permissions: { allow: { length: 1 } } as never },
      ]),
    })

    expect(state.permissionRules.bypassPermissionsModeDisabled).toBe(true)
    expect(state.permissionRules.unreadSettings).toHaveLength(1)
  })

  it('the first snapshot of a session saved in bypass shows it out of bypass, with the file named', async () => {
    const display = await resolveSessionDisplayState({
      payload: { userSpecifiedProviderId: 'provider-a' } as never,
      conversationStore: { getSessionMetadata: async () => ({ permissionMode: 'bypassPermissions' }) as never },
      rows: [],
      cwd: PROJECT,
      sessionId: 's1',
      fs: scriptedFs({}).fs,
      catalog: null,
      permissionSettings: Promise.resolve(unreadUser),
      autoCompactWindows: undefined,
      models: { resolveImmediateSelection: () => null },
      permissions: { resolvePersistedMode: () => ({ mode: 'bypassPermissions' }) },
    })

    expect(display.view.permissionMode).toBe('default')
    expect(display.view.bypassPermissionsModeDisabled).toBe(true)
    expect(display.view.unreadSettings).toEqual([{ path: USER_FILE, reason: 'access', user: true }])
  })
})
