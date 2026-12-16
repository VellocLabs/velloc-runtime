/**
 * The permission gate as a Bash or PowerShell call meets it, with the write
 * guard's host and environment faked (F-45 G20, G22). Shared by the gate's
 * guard tests; `useGuardHost()` registers the per-test setup.
 */
import { afterEach, beforeEach } from 'vitest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import type { UnreadSettingsFile } from '../../settings/settingsReadFailure'
import { buildNativeHooks } from '../../nativeFeatures'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { shellToolSelfVerdict } from '../../permissions/shellDirectoryGuard'
import type { WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { decideToolPermission, type ToolPermissionVerdict } from '../../toolkit/run/toolPermissionGate'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import { declareTool, type ToolContract } from '../../toolkit/toolContract'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

export const PROJ = 'D:\\work\\project'
export const SESSION = 'sess-guard-gate'
const HOME = '/home/u'
const SETTINGS = `${HOME}/.velloc/settings.json`
const ENV = { TEMP: 'C:\\Users\\max\\AppData\\Local\\Temp', USERPROFILE: 'C:\\Users\\max' }

export type ShellName = 'Bash' | 'PowerShell'

export function shellTool(name: ShellName): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' } } },
    description: async () => 'runs',
    selfVerdict: (input: Record<string, unknown>, context: ToolCallContext) => shellToolSelfVerdict(name, input, context),
    readsOnly: (input: Record<string, unknown>) => isHostedToolReadOnly(name, false, input),
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

/** The user settings file: its text, `missing`, or `broken` for a read that fails. */
let settingsFile: string | 'missing' | 'broken' = 'missing'

export function setUserSettings(file: string | 'missing' | 'broken'): void {
  wipeSettingsMemos()
  settingsFile = file
}

/** User settings with `shellGuard.enabled` false. */
export const GUARD_OFF = JSON.stringify({ version: 1, shellGuard: { enabled: false } })

const fs = {
  async readFile(path: string) {
    if (path.replace(/\\/g, '/') !== SETTINGS || settingsFile === 'missing') {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    if (settingsFile === 'broken') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    return settingsFile
  },
} as unknown as RuntimeFs

export type Lists = {
  allow?: string[]
  deny?: string[]
  ask?: string[]
  fences?: { blockReadsOutside?: true; blockWritesOutside?: true }
  unread?: UnreadSettingsFile[]
}

export function contextFor(tool: ToolContract, mode: string, lists: Lists = {}): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: lists.allow ?? [], deny: lists.deny ?? [], ask: lists.ask ?? [] },
      ...lists.fences,
      ...(lists.unread ? { unreadSettings: lists.unread } : {}),
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: SESSION,
  })
  context.readAppState = () => appState
  Object.assign(context.options, { homeDir: HOME, fsOperations: fs })
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

export type Call = { command?: string; mode?: string; name?: ShellName; options?: Record<string, unknown> } & Lists

/** The gate's verdict on one shell call; PowerShell in acceptEdits unless named. */
export function decide(call: Call = {}): Promise<ToolPermissionVerdict> {
  const tool = shellTool(call.name ?? 'PowerShell')
  const context = contextFor(tool, call.mode ?? 'acceptEdits', call)
  Object.assign(context.options, call.options)
  return decideToolPermission(tool, { command: call.command ?? 'npm test' }, context)
}

export const GUARD_HOST = [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE]

/** Each test starts with no settings file, a host listing both primitives and an environment. */
export function useGuardHost(): void {
  beforeEach(() => {
    setUserSettings('missing')
    setHostPrimitives(GUARD_HOST)
    configureGuardEnvironment(() => ENV)
  })
  afterEach(() => {
    wipeSettingsMemos()
    setHostPrimitives(undefined)
    configureGuardEnvironment(null)
  })
}
