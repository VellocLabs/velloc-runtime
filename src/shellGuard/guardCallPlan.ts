/**
 * Contract: whether one allowed shell call runs under the write guard
 * (F-45 G20, G22, G24, G4) and, when it does, the `guard` input the host is
 * handed. Pure. Read top to bottom:
 *   1. not admitted for the guard: guarded are only calls acceptEdits ran
 *      without an ask (`acceptEditsWrite`, `sandboxAutoRun`, `guardAutoRun`),
 *      as the sandbox confines them, unless the mode is now bypassPermissions
 *      or dontAsk; an approval, an allow rule and a read-only line run
 *      unguarded;
 *   2. the guard is unavailable (`guardUnavailable`) → unguarded;
 *   3. no session id within the host's limit → unguarded;
 *   4. no rules (no usable project root, G21) → unguarded;
 *   5. otherwise guarded, with `guardRulesForCall`'s rules.
 * Security: fails open, as settled for F-45: a call that cannot be guarded
 * runs unguarded and is never refused for that reason. `guard` is the only
 * place the rules come from; one in the model's own args is dropped.
 */
import type { BridgeShellGuardInput } from '../browser/bridge/protocol/shellGuard'
import type { ShellAdmission } from '../permissions/confinementPolicy'
import type { NexusShellGuardSettings } from '../settings/settingsTypes'
import { guardRulesForCall, type GuardOmission } from './guardCallRules'
import type { GuardEnvironment } from './guardDefaults'
import { guardRuleBytes } from './guardRuleForm'

/** The `shellGuard` section of the user settings layer, or a file that could not be read. */
export type GuardSettingsRead = { kind: 'read'; section: NexusShellGuardSettings | undefined } | { kind: 'unreadable' }

export type GuardAvailabilityQuery = {
  /** Whether the F-44 sandbox is in effect for the session; it confines the call then (G24). */
  sandboxInEffect: boolean
  settings: GuardSettingsRead
  /** The host's published environment. */
  environment: GuardEnvironment
  /** The variables the call passes to the shell (G28). */
  shellEnvironment?: GuardEnvironment
  /** Whether the host lists the guard primitive the call goes out through (G4). */
  hostGuards: boolean
}

/** Why the guard is not available for a call. */
export type GuardUnavailable = 'sandbox' | 'off' | 'settings-unreadable' | 'no-environment' | 'host'

/**
 * Why the guard cannot be used for a call, or undefined when it can. An
 * unreadable user settings file counts as unavailable: its switch (G22) is
 * not known. An environment with no variables is one the host has not
 * published, and the defaults (the temporary folders among them) would be
 * missing.
 */
export function guardUnavailable(query: GuardAvailabilityQuery): GuardUnavailable | undefined {
  if (query.sandboxInEffect) return 'sandbox'
  if (query.settings.kind === 'unreadable') return 'settings-unreadable'
  if (query.settings.section?.enabled === false) return 'off'
  if (!Object.values(query.environment).some(value => typeof value === 'string' && value.trim() !== '')) {
    return 'no-environment'
  }
  if (!query.hostGuards) return 'host'
  return undefined
}

// `sandboxAutoRun` too: a call auto-run for a sandbox no longer in effect is
// guarded rather than run open.
const GUARDED_ADMISSIONS: ReadonlySet<ShellAdmission> = new Set(['acceptEditsWrite', 'sandboxAutoRun', 'guardAutoRun'])

const UNGUARDED_MODES: ReadonlySet<string> = new Set(['bypassPermissions', 'dontAsk'])

/**
 * Whether a call admitted as `admission` is one the guard holds (G20) when
 * it runs in `mode`. A switch out of acceptEdits after the admission leaves
 * it held, as the sandbox leaves it confined.
 */
export function isGuardedAdmission(mode: string | undefined, admission: ShellAdmission | undefined): boolean {
  if (mode !== undefined && UNGUARDED_MODES.has(mode)) return false
  return admission !== undefined && GUARDED_ADMISSIONS.has(admission)
}

/** The host's limit on `guard.session_id` (G1). */
const GUARD_MAX_SESSION_ID_BYTES = 256

export type GuardCallQuery = GuardAvailabilityQuery & {
  mode: string | undefined
  admission: ShellAdmission | undefined
  sessionId: string | undefined
  /** The session's project root, host-native. */
  projectRoot: string | undefined
  /** The session's additional working directories, host-native. */
  additionalDirectories?: readonly string[]
  /** Folders the person chose to always allow in this session. */
  alwaysAllow?: readonly string[]
}

export type GuardSkip = 'not-admitted' | GuardUnavailable | 'no-session' | 'no-rules'

export type GuardCallPlan =
  | { kind: 'unguarded'; reason: GuardSkip; omitted: GuardOmission[] }
  | { kind: 'guarded'; guard: BridgeShellGuardInput; omitted: GuardOmission[]; named: string[] }

export function planGuardCall(query: GuardCallQuery): GuardCallPlan {
  if (!isGuardedAdmission(query.mode, query.admission)) return { kind: 'unguarded', reason: 'not-admitted', omitted: [] }
  const unavailable = guardUnavailable(query)
  if (unavailable) return { kind: 'unguarded', reason: unavailable, omitted: [] }
  const sessionId = query.sessionId ?? ''
  if (sessionId === '' || guardRuleBytes(sessionId) > GUARD_MAX_SESSION_ID_BYTES) {
    return { kind: 'unguarded', reason: 'no-session', omitted: [] }
  }
  const section = query.settings.kind === 'read' ? query.settings.section : undefined
  const { allow, omitted, named = [] } = guardRulesForCall({
    projectRoot: query.projectRoot,
    additionalDirectories: query.additionalDirectories,
    alwaysAllow: query.alwaysAllow,
    userSettings: section,
    environment: query.environment,
    shellEnvironment: query.shellEnvironment,
  })
  if (allow.length === 0) return { kind: 'unguarded', reason: 'no-rules', omitted }
  return { kind: 'guarded', guard: { session_id: sessionId, allow }, omitted, named }
}

/**
 * A shell call's host args with the plan's `guard`. Args that name no guard
 * and get none are returned as they came. Security: a `guard` in the model's
 * own args is dropped; only the plan sets it.
 */
export function withGuard(
  args: Record<string, unknown>,
  guard: BridgeShellGuardInput | undefined,
): Record<string, unknown> {
  if (!('guard' in args) && !guard) return args
  const { guard: _fromModel, ...rest } = args
  return guard ? { ...rest, guard } : rest
}
