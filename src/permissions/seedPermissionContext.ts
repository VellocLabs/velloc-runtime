import type { WorkingState } from '../runtime/RuntimeTypes'
import { layerFilePath } from '../settings/settingsStore'
import { NEXUS_SETTINGS_FILE_NAME } from '../settings/settingSources'
import {
  unreadSettingsFile,
  type SettingsReadFailure,
  type UnreadSettingsFile,
} from '../settings/settingsReadFailure'
import type { NexusPermissionsSettings } from '../settings/settingsTypes'
import type { SettingsLayer } from '../settings/settingSources'
import type { ExtraWorkspaceRoot, RulesByOrigin } from '../toolkit/permissionVerdict'

/**
 * One settings source's `permissions` block, in merge order. `unread` marks a
 * source whose file exists, or may exist, with content nobody could read.
 */
export type PermissionSettingsBySource = ReadonlyArray<{
  source: SettingsLayer
  permissions: NexusPermissionsSettings | undefined
  unread?: SettingsReadFailure
  /** The source's top-level `allowManagedPermissionRulesOnly: true`; heeded
   *  from `policySettings` alone. */
  managedRulesOnly?: true
}>

/** Whether the managed layer says only its own allow rules count (F-13). */
export function managedRulesOnlyBySettings(perSource: PermissionSettingsBySource): boolean {
  return perSource.some(entry => entry.source === 'policySettings' && entry.managedRulesOnly === true)
}

/**
 * The read and write fences (F-13). Any source turns one on and none turns it
 * off. Security: a source that could not be read may hold either, so it
 * counts as both being on.
 */
export function fencesBySettings(perSource: PermissionSettingsBySource): { reads: boolean; writes: boolean } {
  const unread = perSource.some(entry => entry.unread !== undefined)
  return {
    reads: unread || perSource.some(entry => entry.permissions?.blockReadsOutsideWorkingDirectories === true),
    writes: unread || perSource.some(entry => entry.permissions?.blockWritesOutsideWorkingDirectories === true),
  }
}

/**
 * The sources whose content is unknown, as the person is told about them: one
 * entry per file, since two sources can name the same one, marked `user` when
 * the user settings source names it.
 */
export function unreadPermissionSettings(
  perSource: PermissionSettingsBySource,
): UnreadSettingsFile[] {
  const byPath = new Map<string, UnreadSettingsFile>()
  for (const entry of perSource) {
    if (!entry.unread) continue
    const file = byPath.get(entry.unread.path) ?? unreadSettingsFile(entry.unread)
    byPath.set(entry.unread.path, entry.source === 'userSettings' ? { ...file, user: true } : file)
  }
  return [...byPath.values()]
}

/**
 * Security: whether the session started with a settings file it could not
 * read. Such a session asks before every call that is not read-only, since
 * the rules that would deny or ask are not all known.
 */
export function asksBeforeChanges(
  rules: { unreadSettings?: ReadonlyArray<unknown> } | undefined,
): boolean {
  return (rules?.unreadSettings?.length ?? 0) > 0
}

/** Whether seeding has anything to apply: a block, or a file it could not read. */
export function hasPermissionSettingsToApply(perSource: PermissionSettingsBySource): boolean {
  return perSource.some(
    entry => entry.permissions !== undefined || entry.unread !== undefined || entry.managedRulesOnly === true,
  )
}

/**
 * The input for a read of the permission settings that itself failed: one
 * unread user source, so seeding fails closed instead of seeding nothing.
 */
export function permissionSettingsUnknown(
  settingsHome: string,
  error: unknown,
): PermissionSettingsBySource {
  const path = settingsHome
    ? layerFilePath('userSettings', { homeDir: settingsHome })
    : NEXUS_SETTINGS_FILE_NAME
  return [
    {
      source: 'userSettings',
      permissions: undefined,
      unread: {
        kind: 'permanent',
        path,
        reason: 'io',
        detail: error instanceof Error ? error.message : String(error),
      },
    },
  ]
}

/**
 * Whether any source turns on the bypass killswitch
 * (`permissions.disableBypassPermissionsMode: 'disable'`). One source is
 * enough.
 */
export function isBypassPermissionsDisabledBySettings(
  perSource: PermissionSettingsBySource,
): boolean {
  return perSource.some(
    entry => entry.permissions?.disableBypassPermissionsMode === 'disable',
  )
}

/**
 * Merge settings-declared `additionalDirectories` into the context's
 * `additionalWorkingDirectories` map. Without
 * this, a directory the user granted via the ask banner's "Allow this folder"
 * (which PERSISTS to `permissions.additionalDirectories`) was silently dropped
 * on the next boot and the write re-prompted.
 */
function mergeAdditionalDirectories(
  existing: Map<string, ExtraWorkspaceRoot> | undefined,
  directories: readonly string[],
  source: SettingsLayer,
): Map<string, ExtraWorkspaceRoot> {
  const next = new Map(existing ?? [])
  for (const dir of directories) {
    if (!dir) continue
    // First writer wins, so a runtime `addDirectories` grant keeps its source;
    // the managed layer, which outranks every other, takes the entry over.
    if (next.has(dir) && source !== 'policySettings') continue
    next.set(dir, { path: dir, source })
  }
  return next
}

/**
 * Apply the bypass killswitch to a seeded context: bypass becomes unavailable,
 * and a `defaultMode: 'bypassPermissions'` degrades to `default` (the mode is
 * refused rather than silently running unguarded).
 *
 * Security: a source that could not be read may hold the killswitch, and its
 * deny and ask rules are not loaded, so nothing would stop bypass from
 * allowing what they forbid. It counts as the killswitch being on. The
 * unread files are recorded on the context: the person is told, and the
 * permission gate asks before every call that is not read-only.
 */
function applyBypassKillswitch(
  context: WorkingState['permissionRules'],
  perSource: PermissionSettingsBySource,
): WorkingState['permissionRules'] {
  const unread = unreadPermissionSettings(perSource)
  if (!isBypassPermissionsDisabledBySettings(perSource) && unread.length === 0) return context
  return {
    ...context,
    bypassPermissionsModeDisabled: true,
    mode: context.mode === 'bypassPermissions' ? 'default' : context.mode,
    ...(unread.length > 0 ? { unreadSettings: unread } : {}),
  }
}

/**
 * Load rules per source into `alwaysAllowRules` / `alwaysDenyRules` /
 * `alwaysAskRules` at boot; the merged `ruleLists` is filled too.
 */
export function applyPermissionRulesBySource(
  context: WorkingState['permissionRules'],
  perSource: PermissionSettingsBySource,
): WorkingState['permissionRules'] {
  const next = { ...context }
  const managedOnly = managedRulesOnlyBySettings(perSource)
  // With managed rules only, an allow rule already held from any other origin
  // (a session grant) is dropped with the rest.
  const allowBySource: RulesByOrigin = managedOnly
    ? { ...(next.allowRuleBook?.policySettings ? { policySettings: next.allowRuleBook.policySettings } : {}) }
    : { ...(next.allowRuleBook ?? {}) }
  const denyBySource: RulesByOrigin = { ...(next.denyRuleBook ?? {}) }
  const askBySource: RulesByOrigin = { ...(next.askRuleBook ?? {}) }

  // Also build the merged flat lists for backwards compat.
  const mergedAllow: string[] = []
  const mergedDeny: string[] = []
  const mergedAsk: string[] = []

  // Security: with a source unread, the allow rules of the sources that did
  // read are left out; a rule in the unread file could deny or ask first.
  const holdAllow = perSource.some(entry => entry.unread !== undefined)

  for (const { source, permissions } of perSource) {
    if (!permissions) continue
    const allowCounts = !holdAllow && (!managedOnly || source === 'policySettings')
    if (allowCounts && permissions.allow?.length) {
      allowBySource[source] = [...(allowBySource[source] ?? []), ...permissions.allow]
      mergedAllow.push(...permissions.allow)
    }
    if (permissions.deny?.length) {
      denyBySource[source] = [...(denyBySource[source] ?? []), ...permissions.deny]
      mergedDeny.push(...permissions.deny)
    }
    if (permissions.ask?.length) {
      askBySource[source] = [...(askBySource[source] ?? []), ...permissions.ask]
      mergedAsk.push(...permissions.ask)
    }
    if (permissions.additionalDirectories?.length) {
      next.extraWorkspaceRoots = mergeAdditionalDirectories(
        next.extraWorkspaceRoots,
        permissions.additionalDirectories,
        source,
      )
    }
    if (permissions.defaultMode) {
      next.mode = permissions.defaultMode
    }
  }

  next.allowRuleBook = allowBySource
  next.denyRuleBook = denyBySource
  next.askRuleBook = askBySource

  const fences = fencesBySettings(perSource)
  if (fences.reads) next.blockReadsOutside = true
  if (fences.writes) next.blockWritesOutside = true
  if (managedOnly) next.managedRulesOnly = true

  // Keep the flat ruleLists in sync (session rules added at runtime go here).
  if (mergedAllow.length || mergedDeny.length || mergedAsk.length || managedOnly) {
    next.ruleLists = {
      allow: [...new Set(mergedAllow)],
      deny: [...new Set(mergedDeny)],
      ask: [...new Set(mergedAsk)],
    }
  }

  // The killswitch is evaluated LAST so it also overrides a
  // `defaultMode: 'bypassPermissions'` adopted above.
  return applyBypassKillswitch(next, perSource)
}
