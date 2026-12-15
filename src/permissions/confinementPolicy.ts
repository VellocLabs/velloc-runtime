/**
 * Contract: the confinement of one allowed shell call, and whether a shell
 * tool is offered at all (F-44). Decided from whether the sandbox is in
 * effect for the session, the session mode, how the call was admitted, its
 * shell and the backend description; never from the platform. The sandbox
 * can confine a call when it is in effect and the backend is available, has
 * the workspace-write level and does not list the call's shell as
 * unsupported. Read top to bottom:
 *   1. admitted by the sandbox auto-run → workspace-write, refused when the
 *      sandbox cannot confine the call;
 *   2. the sandbox cannot confine the call → none, as with the setting off;
 *   3. mode bypassPermissions or dontAsk → none;
 *   4. acceptEdits ran it without an ask through its write-command step, or
 *      in place of an ask because the write guard would hold it (F-45) →
 *      workspace-write;
 *   5. anything else (approved on an ask, an allow rule, plan mode, read-only
 *      commands, a hook or mod allow) → none.
 * `read-only` is reserved and never returned.
 * Security: a call the auto-run admitted ran past an ask only because it
 * would be confined, so it never runs at none.
 * Pure.
 */
import type { ShellKind } from '../utils/shellWords'
import type { ConfinementBackend, ConfinementLevel } from './confinementBackend'

/** How a shell call got past the permission checks.
 * - `personApproved`: allowed on an ask, by the person or by a hook answering it.
 * - `allowRule`: an allow rule matched, one "always allow" kept included.
 * - `acceptEditsWrite`: acceptEdits ran a line holding a write command without asking.
 * - `sandboxAutoRun`, `guardAutoRun`: acceptEdits ran the call in place of an ask, because the sandbox confines it or the write guard (F-45) holds it.
 * - `readOnly`: plan mode, or a line of read-only or neutral commands only.
 * - `other`: none of the above.
 */
export type ShellAdmission =
  | 'personApproved'
  | 'allowRule'
  | 'acceptEditsWrite'
  | 'sandboxAutoRun'
  | 'guardAutoRun'
  | 'readOnly'
  | 'other'

/** Why a call that must be confined cannot be. */
export type ConfinementRefusal = 'not-in-effect' | 'backend-unavailable' | 'level-unsupported' | 'shell-not-confined'

export type ConfinementDecision =
  | { kind: 'run'; level: ConfinementLevel }
  | { kind: 'refuse'; reason: ConfinementRefusal }

export type ConfinementQuery = {
  /** Whether the sandbox is in effect for the session: the setting is on and its project can be confined. */
  inEffect: boolean
  /** The session's permission mode. */
  mode: string | undefined
  admission: ShellAdmission
  shell: ShellKind
  /** Absent when the host reported none. */
  backend: ConfinementBackend | undefined
}

const UNCONFINED_MODES: ReadonlySet<string> = new Set(['bypassPermissions', 'dontAsk'])
const RUN_UNCONFINED: ConfinementDecision = { kind: 'run', level: 'none' }
const RUN_CONFINED: ConfinementDecision = { kind: 'run', level: 'workspace-write' }

/** Why the sandbox cannot confine a call, or undefined when it can. */
function cannotConfine(query: Pick<ConfinementQuery, 'inEffect' | 'shell' | 'backend'>): ConfinementRefusal | undefined {
  const { inEffect, shell, backend } = query
  if (!inEffect) return 'not-in-effect'
  if (!backend?.available) return 'backend-unavailable'
  if (!backend.levels.includes('workspace-write')) return 'level-unsupported'
  if (backend.unsupportedShells.includes(shell)) return 'shell-not-confined'
  return undefined
}

export function decideConfinement(query: ConfinementQuery): ConfinementDecision {
  const { mode, admission } = query
  const obstacle = cannotConfine(query)
  if (admission === 'sandboxAutoRun') return obstacle ? { kind: 'refuse', reason: obstacle } : RUN_CONFINED
  if (obstacle) return RUN_UNCONFINED
  if (mode !== undefined && UNCONFINED_MODES.has(mode)) return RUN_UNCONFINED
  return admission === 'acceptEditsWrite' || admission === 'guardAutoRun' ? RUN_CONFINED : RUN_UNCONFINED
}

/** Whether the sandbox can confine a call through `shell`. */
export function canConfineShell(query: Pick<ConfinementQuery, 'inEffect' | 'shell' | 'backend'>): boolean {
  return cannotConfine(query) === undefined
}

/**
 * Whether a shell tool is offered to the model. With the sandbox in effect, a
 * shell the available backend lists as unsupported is withdrawn; otherwise
 * nothing is.
 */
export function isShellToolOffered(query: {
  inEffect: boolean
  backend: ConfinementBackend | undefined
  shell: ShellKind
}): boolean {
  const { inEffect, backend, shell } = query
  if (!inEffect || !backend?.available) return true
  return !backend.unsupportedShells.includes(shell)
}
