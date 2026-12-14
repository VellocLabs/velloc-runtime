/**
 * Contract: the description of the confinement backend the host reports
 * (F-44). The runtime decides from this data only, never from the platform
 * it runs on; a backend for another platform is another description. Ids in
 * `modelNotes`, `gaps`, `unavailableReason` and a hint's `note` are fixed
 * vocabularies whose words the runtime owns.
 */
import type { ShellKind } from '../utils/shellWords'

/** `none` runs unconfined; `read-only` writes nothing; `workspace-write` writes
 *  under the workspace root and the session's private temporary directory. */
export type ConfinementLevel = 'none' | 'read-only' | 'workspace-write'

/** A level a backend can enforce. */
export type EnforcedLevel = Exclude<ConfinementLevel, 'none'>

/** A model-facing note added to a denial whose matched error carries `signature`. */
export type DenialHint = {
  /** Same form as a denial signature. */
  signature: string
  /** A note id. */
  note: string
}

export type ConfinementBackend = {
  id: string
  /** Whether it can confine a call on this machine now. */
  available: boolean
  unavailableReason?: string
  levels: readonly EnforcedLevel[]
  /** The shells it cannot confine; a shell tool's calls run through one shell. */
  unsupportedShells: readonly ShellKind[]
  enforcement: 'full' | 'partial'
  /** With `partial`, ids of what is left open. */
  gaps: readonly string[]
  confines: { writes: boolean; reads: boolean; network: boolean }
  preparation: 'persistent' | 'instant'
  /**
   * Output fragments by which a refused operation shows: literal text matched
   * without regard to case, where `…` stands for any run of characters on the
   * same line.
   */
  denialSignatures: readonly string[]
  /** Ids of limits the model must know when writing a command. */
  modelNotes: readonly string[]
  /** Hints a denial carries when its error matches one of these. */
  denialHints: readonly DenialHint[]
  /** Environment variables that name the temporary directory. */
  tempVariables: readonly string[]
  /** The shapes the host can confine with; absent on a host that takes none. */
  shapes?: readonly ConfinementShapeId[]
  defaultShape?: ConfinementShapeId
  /** The prepare options the host takes. */
  options?: readonly ConfinementOptionId[]
  /** `gaps` and `modelNotes` per shape; the top-level lists are the default shape's. */
  gapsByShape?: Readonly<Partial<Record<ConfinementShapeId, readonly string[]>>>
  modelNotesByShape?: Readonly<Partial<Record<ConfinementShapeId, readonly string[]>>>
}

/** A way of holding a command to its workspace (R39a). */
export type ConfinementShapeId = 'fence' | 'relaxed' | 'strict'
/** A prepare option (R39b). */
export type ConfinementOptionId = 'deny-local-low'

/** The Windows backend's description: writes only, PowerShell only, workspace-write only. */
export const WINDOWS_NATIVE_BACKEND: ConfinementBackend = {
  id: 'windows-native',
  available: true,
  levels: ['workspace-write'],
  unsupportedShells: ['bash'],
  enforcement: 'partial',
  gaps: ['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'],
  confines: { writes: true, reads: false, network: false },
  preparation: 'persistent',
  denialSignatures: [
    'Access is denied',
    'Access to the path … is denied',
    'spawn EPERM',
    'EPERM: operation not permitted',
    'EACCES: permission denied',
    'Permission denied$',
    'Permission denied at … line ',
    '[Errno 13] Permission denied',
    'UnauthorizedAccessException',
  ],
  modelNotes: [],
  denialHints: [],
  tempVariables: ['TMP', 'TEMP'],
}
