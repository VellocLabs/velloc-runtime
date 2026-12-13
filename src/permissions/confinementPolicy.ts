/**
 * Contract: the confinement of one allowed shell call, and whether a shell
 * tool is offered at all (F-44). Decided from the setting, the session mode,
 * how the call was admitted, its shell and the backend description; never
 * from the platform. With the setting on, read top to bottom:
 *   1. mode bypassPermissions or dontAsk → none;
 *   2. approved on an ask (a hook's allow of that ask included) → none;
 *   3. admitted by an allow rule → none;
 *   4. acceptEdits ran it without an ask through its write-command step →
 *      workspace-write, refused instead when the backend is missing or not
 *      available, lacks that level, or lists the call's shell as unsupported;
 *   5. anything else (plan mode, read-only commands, a hook or mod allow) → none.
 * `read-only` is reserved and never returned. A refusal never runs at none.
 * Pure.
 */
import type { ShellKind } from '../utils/shellWords'
import type { ConfinementBackend, ConfinementLevel } from './confinementBackend'

/**
 * How a shell call got past the permission checks.
 * - `personApproved`: allowed on an ask, by the person or by a hook answering it.
 * - `allowRule`: an allow rule matched, one "always allow" kept included.
 * - `acceptEditsWrite`: acceptEdits ran a line holding a write command without asking.
 * - `readOnly`: plan mode, or a line of read-only or neutral commands only.
 * - `other`: none of the above.
 */
export type ShellAdmission = 'personApproved' | 'allowRule' | 'acceptEditsWrite' | 'readOnly' | 'other'

/** Why a call that must be confined cannot be. */
export type ConfinementRefusal = 'backend-unavailable' | 'level-unsupported' | 'shell-not-confined'

export type ConfinementDecision =
  | { kind: 'run'; level: ConfinementLevel }
  | { kind: 'refuse'; reason: ConfinementRefusal }

export type ConfinementQuery = {
  /** The sandbox setting. */
  enabled: boolean
  /** The session's permission mode. */
  mode: string | undefined
  admission: ShellAdmission
  shell: ShellKind
  /** Absent when the host reported none. */
  backend: ConfinementBackend | undefined
}

const UNCONFINED_MODES: ReadonlySet<string> = new Set(['bypassPermissions', 'dontAsk'])
const RUN_UNCONFINED: ConfinementDecision = { kind: 'run', level: 'none' }

export function decideConfinement(query: ConfinementQuery): ConfinementDecision {
  const { enabled, mode, admission, shell, backend } = query
  if (!enabled) return RUN_UNCONFINED
  if (mode !== undefined && UNCONFINED_MODES.has(mode)) return RUN_UNCONFINED
  if (admission !== 'acceptEditsWrite') return RUN_UNCONFINED

  if (!backend?.available) return { kind: 'refuse', reason: 'backend-unavailable' }
  if (!backend.levels.includes('workspace-write')) return { kind: 'refuse', reason: 'level-unsupported' }
  if (backend.unsupportedShells.includes(shell)) return { kind: 'refuse', reason: 'shell-not-confined' }
  return { kind: 'run', level: 'workspace-write' }
}

/**
 * Whether a shell tool is offered to the model. With the setting on, a
 * shell the available backend lists as unsupported is withdrawn; a missing or
 * unavailable backend withdraws nothing, and its confined calls are refused
 * by `decideConfinement` instead.
 */
export function isShellToolOffered(query: {
  enabled: boolean
  backend: ConfinementBackend | undefined
  shell: ShellKind
}): boolean {
  const { enabled, backend, shell } = query
  if (!enabled || !backend?.available) return true
  return !backend.unsupportedShells.includes(shell)
}
