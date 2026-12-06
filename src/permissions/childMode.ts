/**
 * The permission mode a sub-agent works in, derived from its parent's current
 * mode and the mode its agent definition declares. Pure (F-13).
 *
 * - No declaration: the parent's mode.
 * - Parent in `bypassPermissions` or `acceptEdits`: the parent's mode; the
 *   declaration is ignored.
 * - Parent in `plan`: `plan`.
 * - Parent in `default` or `dontAsk`: the declaration, except that a declared
 *   `bypassPermissions` never takes effect (the parent's mode stays).
 * - Parent in a mode not listed above: the parent's mode.
 */

import { coerceSessionMode, mayEnterMode, SETTINGS_MODE_IDS, type SessionMode, type SettingsModeId } from './sessionModes'

/** Parent modes under which a declared mode other than bypass takes effect. */
const DECLARATION_HONOURED_UNDER: readonly SessionMode[] = ['default', 'dontAsk']

/** The mode a child works in under a parent in `parent`, with `declared` from
 *  its definition (absent when it declares none). */
export function deriveChildMode(parent: SessionMode, declared: SessionMode | undefined): SessionMode {
  if (declared === undefined) return parent
  if (parent === 'plan') return 'plan'
  if (!DECLARATION_HONOURED_UNDER.includes(parent)) return parent
  return declared === 'bypassPermissions' ? parent : declared
}

/** Whether a request for `requested` asks for bypass the derivation would not
 *  grant under a parent in `parent`. The check a child session's requested
 *  mode passes (F-36): it starts in any other mode it asks for. */
export function bypassRefused(parent: SessionMode, requested: SessionMode): boolean {
  return requested === 'bypassPermissions' && deriveChildMode(parent, requested) !== requested
}

/** Read an agent definition's declared mode: a settings mode id, or absent
 *  for a missing, empty, non-string or unknown value. */
export function parseDeclaredMode(value: unknown): SettingsModeId | undefined {
  const text = typeof value === 'string' ? value.trim() : ''
  const known: readonly string[] = SETTINGS_MODE_IDS
  return known.includes(text) ? (text as SettingsModeId) : undefined
}

type ModeCarrier = { permissionRules: { mode: string; bypassPermissionsModeDisabled?: boolean } }

/**
 * A reader of a sub-agent's state whose `permissionRules.mode` is the derived
 * mode: `readParentMode` is called at each read, so a parent's switch reaches
 * the child's next permission check. With no parent mode to read, the child's
 * own stored mode stands in for it. Security: a derived `bypassPermissions`
 * under the child's own kill switch reads as `default`. The returned state is
 * the same object for the same input state and derived mode.
 */
export function derivedModeReader<S extends ModeCarrier>(
  readState: () => S,
  readParentMode: () => SessionMode | null,
  declared: SessionMode | undefined,
): () => S {
  let lastInput: S | undefined
  let lastMode: string | undefined
  let lastOutput: S | undefined
  return () => {
    const state = readState()
    const parent = readParentMode() ?? coerceSessionMode(state.permissionRules.mode)
    const derived = deriveChildMode(parent, declared)
    const mode = mayEnterMode(derived, state.permissionRules) ? derived : 'default'
    if (state === lastInput && mode === lastMode && lastOutput) return lastOutput
    lastInput = state
    lastMode = mode
    lastOutput =
      state.permissionRules.mode === mode
        ? state
        : ({ ...state, permissionRules: { ...state.permissionRules, mode } } as S)
    return lastOutput
  }
}

/** What the runtime's init options say about a session's place under a parent. */
export type ChildModeOptions = {
  isSubAgent?: boolean
  modParentSessionId?: string
  subAgentDeclaredMode?: unknown
}

/**
 * The state reader a runtime installs: for a background sub-agent with a
 * parent session, `derivedModeReader` over its parent's live mode; for any
 * other session, `readState` itself.
 */
export function sessionStateReader<S extends ModeCarrier>(
  options: ChildModeOptions,
  readState: () => S,
  readParentMode: (parentSessionId: string) => SessionMode | null,
): () => S {
  const parentSessionId = options.isSubAgent === true ? options.modParentSessionId : undefined
  if (!parentSessionId) return readState
  return derivedModeReader(
    readState,
    () => readParentMode(parentSessionId),
    parseDeclaredMode(options.subAgentDeclaredMode),
  )
}
