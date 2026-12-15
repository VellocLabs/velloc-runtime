/**
 * Worker-side handlers for the `shellGuard` bridge namespace; owns the
 * `shellGuard` section of the USER settings file only (F-45 G21: a repository
 * cannot widen what a guarded command may write). Security: `setField` refuses
 * a folder that is not in rule form (G1) and an unknown ecosystem id, and
 * writes nothing then.
 */

import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  ShellGuardBridgeActionMap,
  ShellGuardFieldPatch,
  ShellGuardValues,
} from '../protocol'
import type { RuntimeFs } from '../../../utils/fs/runtimeFs'
import type { NexusShellGuardSettings } from '../../../settings/settingsTypes'
import { readUserLayer, updateSectionInSource } from '../../../settings/settingsStore'
import {
  GUARD_ECOSYSTEMS,
  guardDefaults,
  isGuardEcosystem,
  type GuardEnvironment,
} from '../../../shellGuard/guardDefaults'
import { GUARD_MAX_RULES, guardFolderKey, isGuardRuleForm } from '../../../shellGuard/guardRuleForm'

export type ShellGuardAdapterContext = {
  /** User home directory the settings file anchors to (`resolveSettingsRoot`). */
  homeDir: string
  fs: RuntimeFs
  /** The published host environment the default folders resolve from. */
  environment: () => GuardEnvironment
  /** Fires after a successful `setField`; broadcasts `shellGuard.changed`. */
  broadcastChanged?: (payload: { values: ShellGuardValues }) => void
}

export type ShellGuardAction = keyof ShellGuardBridgeActionMap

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

async function handleSnapshot(ctx: ShellGuardAdapterContext): Promise<ShellGuardBridgeActionMap['snapshot']['result']> {
  const { settings } = await readUserLayer(ctx.homeDir, ctx.fs)
  return { values: valuesOf(settings.shellGuard, ctx.environment()) }
}

async function handleSetField(
  payload: ShellGuardBridgeActionMap['setField']['payload'],
  ctx: ShellGuardAdapterContext,
): Promise<ShellGuardBridgeActionMap['setField']['result']> {
  const patch = payload?.patch === undefined ? {} : payload.patch
  checkPatch(patch)
  const updated = await updateSectionInSource('userSettings', { homeDir: ctx.homeDir }, ctx.fs, 'shellGuard', prev =>
    applyPatch(prev, patch),
  )
  const values = valuesOf(updated.shellGuard, ctx.environment())
  ctx.broadcastChanged?.({ values })
  return { ok: true, values }
}

/** Exported for unit tests that call the handlers without a request envelope. */
export const shellGuardHandlers = {
  snapshot: handleSnapshot,
  setField: handleSetField,
}

/** Dispatches a `shellGuard/*` request; a handler's error answers `{ ok: false }`. */
export async function handleShellGuardBridgeRequest(
  request: BrowserBridgeRequest,
  ctx: ShellGuardAdapterContext,
): Promise<BrowserBridgeResponse> {
  const action = request.route.action as ShellGuardAction
  try {
    let result: unknown
    switch (action) {
      case 'snapshot':
        result = await handleSnapshot(ctx)
        break
      case 'setField':
        result = await handleSetField(request.payload as ShellGuardBridgeActionMap['setField']['payload'], ctx)
        break
      default: {
        const _exhaustive: never = action
        return {
          id: request.id,
          route: request.route,
          ok: false,
          error: { code: 'unknown_action', message: `Unknown shellGuard action: ${String(_exhaustive)}` },
        }
      }
    }
    return { id: request.id, route: request.route, ok: true, result } as BrowserBridgeResponse
  } catch (e) {
    return {
      id: request.id,
      route: request.route,
      ok: false,
      error: {
        code: e instanceof ShellGuardPatchError ? 'invalid_payload' : 'shellGuard_handler_error',
        message: e instanceof Error ? e.message : String(e),
      },
    }
  }
}
