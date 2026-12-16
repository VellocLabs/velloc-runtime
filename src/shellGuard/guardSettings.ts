/**
 * Reads and writes the `shellGuard` section of the USER settings file only
 * (F-45 G21: a repository cannot widen what a guarded command may write); the
 * runtime's `/debug guard` uses it. Security: `writeGuardSettings` refuses a
 * folder that is not in rule form (G1) and an unknown ecosystem id, and writes
 * nothing then.
 */

import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type { NexusShellGuardSettings } from '../settings/settingsTypes'
import { readUserLayer, updateSectionInSource } from '../settings/settingsStore'
import {
  GUARD_ECOSYSTEMS,
  guardDefaults,
  isGuardEcosystem,
  type GuardEnvironment,
} from './guardDefaults'
import { GUARD_MAX_RULES, guardFolderKey, isGuardRuleForm } from './guardRuleForm'

/** One ecosystem's generated default folders and its switch. */
export type ShellGuardDefaultsGroup = {
  /** A `GuardEcosystem` id. */
  ecosystem: string
  /** False when `shellGuard.defaults.<ecosystem>` is `false`. */
  on: boolean
  /** The folders this computer's environment resolves, listed even when off. */
  folders: string[]
}

export type ShellGuardValues = {
  /** `shellGuard.enabled`, default true. */
  enabled: boolean
  /** `shellGuard.allowWrite`, the entries a call can use. */
  allowWrite: string[]
  /** Every ecosystem, in table order. */
  defaults: ShellGuardDefaultsGroup[]
}

export type ShellGuardFieldPatch = {
  /** `null` clears the field (back to on). */
  enabled?: boolean | null
  /** Replaces the list; `null` or `[]` clears it. Every entry must be in rule form. */
  allowWrite?: string[] | null
  /** Per ecosystem: `false` switches its defaults off, `true` back on. */
  defaults?: Record<string, boolean>
}

export type ShellGuardSettingsContext = {
  /** User home directory the settings file anchors to. */
  homeDir: string
  fs: RuntimeFs
  /** The published host environment the default folders resolve from. */
  environment: () => GuardEnvironment
}

export class ShellGuardPatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShellGuardPatchError'
  }
}

/**
 * The stored folders a call can use: trimmed, in G1 form, each folder once.
 * A hand-edited entry that fails is never sent (G21), and listing it would
 * make every later save of the whole list fail; the next save drops it.
 */
function usableFolders(stored: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of stored) {
    const folder = typeof raw === 'string' ? raw.trim() : ''
    if (!isGuardRuleForm(folder) || seen.has(guardFolderKey(folder))) continue
    seen.add(guardFolderKey(folder))
    out.push(folder)
  }
  return out
}

function valuesOf(section: NexusShellGuardSettings | undefined, environment: GuardEnvironment): ShellGuardValues {
  // `%TEMP%` and `%TMP%` are often one folder: each group lists a path once.
  const folders = new Map<string, Set<string>>(GUARD_ECOSYSTEMS.map(id => [id, new Set()]))
  // The folders a call gets without a project environment (G28): a host
  // variable the shell does not inherit relocates nothing.
  for (const entry of guardDefaults(environment, { relocations: {} })) folders.get(entry.ecosystem)!.add(entry.path)
  return {
    enabled: section?.enabled !== false,
    allowWrite: usableFolders(section?.allowWrite ?? []),
    defaults: GUARD_ECOSYSTEMS.map(ecosystem => ({
      ecosystem,
      on: section?.defaults?.[ecosystem] !== false,
      folders: [...folders.get(ecosystem)!],
    })),
  }
}

/** Throws `ShellGuardPatchError` for a patch that must write nothing. */
const PATCH_KEYS = new Set(['enabled', 'allowWrite', 'defaults'])

function checkPatch(patch: ShellGuardFieldPatch): void {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ShellGuardPatchError('patch must be an object')
  }
  for (const key of Object.keys(patch)) {
    if (!PATCH_KEYS.has(key)) throw new ShellGuardPatchError(`unknown field: ${key}`)
  }
  if (patch.enabled !== undefined && patch.enabled !== null && typeof patch.enabled !== 'boolean') {
    throw new ShellGuardPatchError('enabled must be a boolean or null')
  }
  if (patch.allowWrite !== undefined && patch.allowWrite !== null) {
    if (!Array.isArray(patch.allowWrite)) throw new ShellGuardPatchError('allowWrite must be a list')
    if (patch.allowWrite.length > GUARD_MAX_RULES) {
      throw new ShellGuardPatchError(`allowWrite holds more than ${GUARD_MAX_RULES} folders`)
    }
    const seen = new Set<string>()
    for (const folder of patch.allowWrite) {
      if (typeof folder !== 'string' || !isGuardRuleForm(folder.trim())) {
        throw new ShellGuardPatchError(`not a full folder path: ${String(folder)}`)
      }
      const key = guardFolderKey(folder)
      if (seen.has(key)) throw new ShellGuardPatchError(`folder listed twice: ${folder}`)
      seen.add(key)
    }
  }
  if (patch.defaults !== undefined) {
    if (!patch.defaults || typeof patch.defaults !== 'object') {
      throw new ShellGuardPatchError('defaults must be an object')
    }
    for (const [id, on] of Object.entries(patch.defaults)) {
      if (!isGuardEcosystem(id)) throw new ShellGuardPatchError(`unknown ecosystem: ${id}`)
      if (typeof on !== 'boolean') throw new ShellGuardPatchError(`defaults.${id} must be a boolean`)
    }
  }
}

/** The next section: sparse, `undefined` when nothing is left. */
function applyPatch(
  prev: NexusShellGuardSettings | undefined,
  patch: ShellGuardFieldPatch,
): NexusShellGuardSettings | undefined {
  const next: NexusShellGuardSettings = { ...(prev ?? {}) }
  if (patch.enabled !== undefined) {
    // On is the default, so only `false` is stored.
    if (patch.enabled === false) next.enabled = false
    else delete next.enabled
  }
  if (patch.allowWrite !== undefined) {
    const list = (patch.allowWrite ?? []).map(folder => folder.trim())
    if (list.length > 0) next.allowWrite = list
    else delete next.allowWrite
  }
  if (patch.defaults !== undefined) {
    // A hand-written `true` is the default too, so only `false` is kept.
    const off: Record<string, false> = {}
    for (const [id, on] of Object.entries(prev?.defaults ?? {})) if (on === false) off[id] = false
    for (const [id, on] of Object.entries(patch.defaults)) {
      if (on) delete off[id]
      else off[id] = false
    }
    if (Object.keys(off).length > 0) next.defaults = off
    else delete next.defaults
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** The section as a call reads it, with the default folders this environment resolves. */
export async function readGuardSettings(ctx: ShellGuardSettingsContext): Promise<ShellGuardValues> {
  const { settings } = await readUserLayer(ctx.homeDir, ctx.fs)
  return valuesOf(settings.shellGuard, ctx.environment())
}

/** Applies `patch` to the user layer; throws `ShellGuardPatchError` and writes nothing for a bad patch. */
export async function writeGuardSettings(
  patch: ShellGuardFieldPatch,
  ctx: ShellGuardSettingsContext,
): Promise<ShellGuardValues> {
  checkPatch(patch)
  const updated = await updateSectionInSource('userSettings', { homeDir: ctx.homeDir }, ctx.fs, 'shellGuard', prev =>
    applyPatch(prev, patch),
  )
  return valuesOf(updated.shellGuard, ctx.environment())
}

/**
 * Builds the patch from the stored folders a call can use, inside the same
 * serialized read-modify-write, so a write that lands between a read and this
 * one is never lost. `plan` returning `null` writes nothing; a bad patch
 * throws `ShellGuardPatchError` and writes nothing.
 */
export async function editGuardSettings(
  plan: (current: { allowWrite: string[] }) => ShellGuardFieldPatch | null,
  ctx: ShellGuardSettingsContext,
): Promise<ShellGuardValues> {
  const updated = await updateSectionInSource('userSettings', { homeDir: ctx.homeDir }, ctx.fs, 'shellGuard', prev => {
    const patch = plan({ allowWrite: usableFolders(prev?.allowWrite ?? []) })
    if (patch === null) return prev
    checkPatch(patch)
    return applyPatch(prev, patch)
  })
  return valuesOf(updated.shellGuard, ctx.environment())
}
