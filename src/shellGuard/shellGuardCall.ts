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
  isGuardedAdmission,
  planGuardCall,
  type GuardCallPlan,
  type GuardSettingsRead,
} from './guardCallPlan'
import { currentGuardEnvironment } from './guardEnvironmentHolder'
import type { GuardEnvironment } from './guardDefaults'
import { isPosixGuardEnvironment } from './guardRuleForm'
import { nativizeForHost } from '../utils/hostPathForm'
import { fsForContext, type RuntimeFs } from '../utils/fs/runtimeFs'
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

/** Whether the write guard is switched on in the user settings; on when the file cannot be read. */
export async function shellGuardEnabledAtBuild(homeDir: string | undefined, fs: RuntimeFs): Promise<boolean> {
  if (!homeDir) return true
  try {
    const result = await readUserLayer(homeDir, fs)
    return result.unread ? true : result.settings.shellGuard?.enabled !== false
  } catch {
    return true
  }
}

/** The session's permission rules; absent where a caller's context carries no state. */
function permissionRulesOf(context: GuardContext) {
  return context.readAppState?.()?.permissionRules
}

/** The session's additional working directories, host-native. */
function additionalDirectoriesOf(context: GuardContext): string[] {
  const roots = permissionRulesOf(context)?.extraWorkspaceRoots
  if (!(roots instanceof Map)) return []
  return [...roots.keys()].map(root => nativizeForHost(root, context.options.cwd))
}

type GuardFacts = {
  sandboxInEffect: boolean
  hostGuards: boolean
  admission: ShellAdmission | undefined
  shellEnvironment?: GuardEnvironment
}

/** The plan for a call of this session with these facts. */
async function planFor(context: GuardContext, facts: GuardFacts): Promise<GuardCallPlan> {
  const { projectRoot, cwd, sessionId } = context.options
  return planGuardCall({
    mode: permissionRulesOf(context)?.mode,
    admission: facts.admission,
    sandboxInEffect: facts.sandboxInEffect,
    settings: await readGuardSettings(context),
    environment: currentGuardEnvironment(),
    shellEnvironment: facts.shellEnvironment,
    hostGuards: facts.hostGuards,
    sessionId: sessionId || undefined,
    projectRoot: projectRoot ? nativizeForHost(projectRoot, cwd) : undefined,
    additionalDirectories: additionalDirectoriesOf(context),
    alwaysAllow: permissionRulesOf(context)?.guardFolders ?? [],
  })
}

/**
 * Security: whether the guard would hold a shell call of this session, as
 * the permission gate asks before an auto-run (G20): the same plan the call
 * gets, so a call the gate runs without an ask is one the plan guards. Both
 * guard primitives are needed: the runtime may send a call out as a spawn.
 */
export async function isGuardAvailable(
  context: GuardContext,
  sandboxInEffect: boolean,
  hostServes: (primitive: string) => boolean = hostServesPrimitive,
): Promise<boolean> {
  const hostGuards = hostServes(EXEC_GUARD_PRIMITIVE) && hostServes(SPAWN_GUARD_PRIMITIVE)
  const plan = await planFor(context, { sandboxInEffect, hostGuards, admission: 'guardAutoRun' })
  return plan.kind === 'guarded'
}

export type ShellGuardCall = {
  admission: ShellAdmission | undefined
  /** Whether the F-44 sandbox confines the call (G24). */
  sandboxInEffect: boolean
  /** The call goes out as a persistent spawn, not through the host's shell tool. */
  viaSpawn: boolean
  /**
   * The variables the call sends with the command. The host passes the shell
   * only a fixed set of its own, so a tool's relocation variable reaches the
   * shell only from here (G28).
   */
  shellEnvironment?: GuardEnvironment
  hostServes?: (primitive: string) => boolean
}

/**
 * Makes the folders the person named that are not there yet: a POSIX host
 * can open only a folder that exists. A generated default is not made here.
 * One that cannot be made stays closed, and its refusals are reported.
 */
async function makeNamedFolders(context: GuardContext, named: readonly string[]): Promise<void> {
  const fs = fsForContext(context)
  await Promise.all(named.filter(path => !path.includes('*')).map(async path => {
    try {
      await fs.stat(path)
    } catch {
      await fs.mkdir(path).catch(() => {})
    }
  }))
}

let lastOmitted = ''

/** The guard plan for one allowed shell call. Never throws. */
export async function planHostShellGuard(context: GuardContext, call: ShellGuardCall): Promise<GuardCallPlan> {
  const serves = call.hostServes ?? hostServesPrimitive
  // Most calls are not the guard's: settle them before reading the settings file.
  if (!isGuardedAdmission(permissionRulesOf(context)?.mode, call.admission)) {
    return { kind: 'unguarded', reason: 'not-admitted', omitted: [] }
  }
  const plan = await planFor(context, {
    admission: call.admission,
    sandboxInEffect: call.sandboxInEffect,
    hostGuards: serves(call.viaSpawn ? SPAWN_GUARD_PRIMITIVE : EXEC_GUARD_PRIMITIVE),
    shellEnvironment: call.shellEnvironment,
  })
  if (plan.kind === 'guarded' && isPosixGuardEnvironment(currentGuardEnvironment())) {
    await makeNamedFolders(context, plan.named)
  }
  // Logged once per distinct list: the same folders are left out of every call.
  const omitted = JSON.stringify(plan.omitted)
  if (plan.omitted.length > 0 && omitted !== lastOmitted) {
    console.warn('[shellGuard] rules left out of a guarded call:', plan.omitted)
  }
  lastOmitted = omitted
  return plan
}
