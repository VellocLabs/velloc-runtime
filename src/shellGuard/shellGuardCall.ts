/**
 * The write guard around one Bash / PowerShell call (F-45): reads what the
 * pure plan needs (the user settings layer, the published environment, the
 * host's primitives, the session's folders) and asks `planGuardCall`.
 * Security: only the user settings layer is read, never the merged settings
 * (G21). Fails open: a read that fails leaves the call unguarded.
 */
import {
  EXEC_GUARD_PRIMITIVE,
  SPAWN_GUARD_PRIMITIVE,
} from '../browser/bridge/protocol/shellGuard'
import { hostServesPrimitive } from '../models/drivers/hostPrimitives'
import type { ShellAdmission } from '../permissions/confinementPolicy'
import { readUserLayer } from '../settings/settingsStore'
import {
  guardUnavailable,
  isGuardedAdmission,
  planGuardCall,
  type GuardCallPlan,
  type GuardSettingsRead,
} from './guardCallPlan'
import { currentGuardEnvironment } from './guardEnvironmentHolder'
import { nativizeForHost } from '../utils/hostPathForm'
import { fsForContext } from '../utils/fs/runtimeFs'
import type { ToolCallContext } from '../toolkit/toolCallContext'

type GuardContext = Pick<ToolCallContext, 'options' | 'readAppState'>

/** The `shellGuard` section of the user settings layer; unreadable without a home or on a failed read. */
export async function readGuardSettings(context: Pick<ToolCallContext, 'options'>): Promise<GuardSettingsRead> {
  const { homeDir } = context.options
  if (!homeDir) return { kind: 'unreadable' }
  try {
    const result = await readUserLayer(homeDir, fsForContext(context))
    if (result.unread) return { kind: 'unreadable' }
    return { kind: 'read', section: result.settings.shellGuard }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** The session's additional working directories, host-native. */
function additionalDirectoriesOf(context: GuardContext): string[] {
  const roots = context.readAppState().permissionRules.extraWorkspaceRoots
  if (!(roots instanceof Map)) return []
  return [...roots.keys()].map(root => nativizeForHost(root, context.options.cwd))
}

/**
 * Whether the guard can hold a shell call of this session, as the permission
 * gate asks before an auto-run (G20). Both guard primitives are needed: the
 * runtime may send a foreground call out as a background spawn.
 */
export async function isGuardAvailable(
  context: GuardContext,
  sandboxInEffect: boolean,
  hostServes: (primitive: string) => boolean = hostServesPrimitive,
): Promise<boolean> {
  return (
    guardUnavailable({
      sandboxInEffect,
      settings: await readGuardSettings(context),
      environment: currentGuardEnvironment(),
      hostGuards: hostServes(EXEC_GUARD_PRIMITIVE) && hostServes(SPAWN_GUARD_PRIMITIVE),
    }) === undefined
  )
}

export type ShellGuardCall = {
  admission: ShellAdmission | undefined
  /** Whether the F-44 sandbox is in effect for the session (G24). */
  sandboxInEffect: boolean
  /** The call goes out as a persistent spawn, not through the host's shell tool. */
  viaSpawn: boolean
  hostServes?: (primitive: string) => boolean
}

/** The guard plan for one allowed shell call. Never throws. */
export async function planHostShellGuard(context: GuardContext, call: ShellGuardCall): Promise<GuardCallPlan> {
  const serves = call.hostServes ?? hostServesPrimitive
  const mode = context.readAppState().permissionRules.mode
  // Most calls are not the guard's: settle them before reading the settings file.
  if (!isGuardedAdmission(mode, call.admission)) return { kind: 'unguarded', reason: 'not-admitted', omitted: [] }
  const { projectRoot, cwd, sessionId } = context.options
  const plan = planGuardCall({
    mode,
    admission: call.admission,
    sandboxInEffect: call.sandboxInEffect,
    settings: await readGuardSettings(context),
    environment: currentGuardEnvironment(),
    hostGuards: serves(call.viaSpawn ? SPAWN_GUARD_PRIMITIVE : EXEC_GUARD_PRIMITIVE),
    sessionId: sessionId || undefined,
    projectRoot: projectRoot ? nativizeForHost(projectRoot, cwd) : undefined,
    additionalDirectories: additionalDirectoriesOf(context),
    // The session's "always allow" folders arrive with the escalation ask (G27).
    alwaysAllow: [],
  })
  if (plan.omitted.length > 0) {
    console.warn('[shellGuard] rules left out of a guarded call:', plan.omitted)
  }
  return plan
}
