/**
 * Contract: the allowed folders of one guarded shell call (F-45 G21), in the
 * order project root, additional working directories, the session's "always
 * allow" folders, the user's `shellGuard.allowWrite`, then the generated
 * defaults of the ecosystems not switched off. Pure: no filesystem or host
 * call. Each rule is checked against the host's form and limits (G1); a rule
 * that fails is left out and reported in `omitted`, and the call keeps the
 * rest. No usable project root gives no rules: the caller runs the call
 * unguarded (fails open).
 * Security: `userSettings` is the user settings layer's section only, never
 * the merged settings, so a repository's settings cannot widen the list.
 */
import type { NexusShellGuardSettings } from '../settings/settingsTypes'
import { guardDefaults, type GuardEnvironment } from './guardDefaults'
import {
  GUARD_MAX_RULE_BYTES,
  GUARD_MAX_RULES,
  guardFolderKey,
  guardRuleBytes,
  isGuardRuleForm,
  isPosixGuardEnvironment,
} from './guardRuleForm'

export type GuardRuleSource = 'projectRoot' | 'additionalDirectory' | 'alwaysAllow' | 'settings' | 'default'

export type GuardCallRulesInput = {
  projectRoot: string | undefined
  additionalDirectories?: readonly string[]
  /** Folders the person chose to always allow in this session. */
  alwaysAllow?: readonly string[]
  /** The `shellGuard` section of the user settings layer. */
  userSettings?: NexusShellGuardSettings
  /** The host's published environment, for the generated defaults. */
  environment: GuardEnvironment
  /** The variables the call passes to the shell; relocations are read here (G28). */
  shellEnvironment?: GuardEnvironment
}

/** A rule left out: `form` fails G1, `limit` would pass 256 rules or 32 KiB. */
export type GuardOmission = { path: string; source: GuardRuleSource; reason: 'form' | 'limit' }

export type GuardCallRules = {
  /** The rules to send, project root first; empty when the call cannot be guarded. */
  allow: string[]
  omitted: GuardOmission[]
  /** Those of `allow` the person named: added directories, always-allow, `allowWrite`. */
  named?: string[]
}

export function guardRulesForCall(input: GuardCallRulesInput): GuardCallRules {
  const posix = isPosixGuardEnvironment(input.environment)
  const root = input.projectRoot?.trim() ?? ''
  if (!isGuardRuleForm(root, posix)) {
    return { allow: [], omitted: root ? [{ path: root, source: 'projectRoot', reason: 'form' }] : [] }
  }
  const settings = input.userSettings ?? {}
  // Only `false` switches an ecosystem off, as `/debug guard defaults` writes it.
  const off = new Set(Object.entries(settings.defaults ?? {}).filter(([, on]) => on === false).map(([id]) => id))
  const candidates: Array<{ path: string; source: GuardRuleSource }> = [
    { path: root, source: 'projectRoot' },
    ...(input.additionalDirectories ?? []).map(path => ({ path, source: 'additionalDirectory' as const })),
    ...(input.alwaysAllow ?? []).map(path => ({ path, source: 'alwaysAllow' as const })),
    ...(settings.allowWrite ?? []).map(path => ({ path, source: 'settings' as const })),
    ...guardDefaults(input.environment, { off, relocations: input.shellEnvironment ?? {} }).map(entry => ({ path: entry.path, source: 'default' as const })),
  ]

  const allow: string[] = []
  const named: string[] = []
  const omitted: GuardOmission[] = []
  const seen = new Set<string>()
  let bytes = 0
  // Past a limit every later rule is left out, so the list is a cut in source order.
  let full = false
  for (const { path: raw, source } of candidates) {
    const path = raw.trim()
    if (!isGuardRuleForm(path, posix)) {
      omitted.push({ path: raw, source, reason: 'form' })
      continue
    }
    const key = guardFolderKey(path, posix)
    if (seen.has(key)) continue
    seen.add(key)
    const size = guardRuleBytes(path)
    if (full || allow.length >= GUARD_MAX_RULES || bytes + size > GUARD_MAX_RULE_BYTES) {
      full = true
      omitted.push({ path, source, reason: 'limit' })
      continue
    }
    allow.push(path)
    if (source !== 'projectRoot' && source !== 'default') named.push(path)
    bytes += size
  }
  return { allow, omitted, named }
}
