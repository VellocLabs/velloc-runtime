// `confinement` capability (F-44): the host's confinement backend and the
// workspace operations. The runtime decides the level; the host carries it
// out.

export type BridgeConfinementLevel = 'none' | 'read-only' | 'workspace-write'

/**
 * How a confined call is held to its workspace (F-44). A host lists the
 * shapes it knows in `BridgeConfinementBackend.shapes`; an id it does not
 * know is refused, never replaced by another shape.
 */
export type BridgeConfinementShape = 'fence' | 'relaxed' | 'strict'

/** Prepare options a host lists in `BridgeConfinementBackend.options`. */
export type BridgeConfinementOption = 'deny-local-low'

/** Readiness reasons beyond an empty string (prepared). */
export type BridgeWorkspaceReadinessReason =
  | ''
  | 'not-prepared'
  | 'acl-reordered'
  | 'workspace-shape-mismatch'

/**
 * The policy of one confined shell call (F-44): the `confinement` input of
 * `exec.bash`, `exec.powerShell` and `shell.spawn`. Sent only to a host that
 * lists the matching primitive; a host that does not would run the command
 * unconfined, so the runtime refuses the call instead.
 */
export type BridgeConfinementPolicy = {
  level: BridgeConfinementLevel
  /** Host-native absolute path. */
  workspace_root: string
  session_id: string
  /**
   * Omitted means 'fence'. Send it only to a host whose backend lists
   * `shapes`: an older host refuses the unknown key.
   */
  shape?: BridgeConfinementShape
}

/** The primitives a host lists when it honours `confinement` on a shell call. */
export const EXEC_CONFINEMENT_PRIMITIVE = 'exec.confinement'
export const SPAWN_CONFINEMENT_PRIMITIVE = 'shell.spawn.confinement'

/** The host's confinement backend, as it describes itself (F-44 R5). */
export type BridgeConfinementBackend = {
  /** A label for logs and diagnostics; no behaviour keys off it (R1). */
  id: string
  available: boolean
  /** Short id when `available` is false; empty otherwise. */
  unavailableReason: string
  levels: BridgeConfinementLevel[]
  unsupportedShells: string[]
  enforcement: 'full' | 'partial'
  confines: { writes: boolean; reads: boolean; network: boolean }
  preparation: 'persistent' | 'instant'
  gaps: string[]
  denialSignatures: string[]
  modelNotes: string[]
  tempVariables: string[]
  /**
   * The shapes the host can confine with. Absent on an older host, which
   * knows one shape and ignores `shape` on prepare and readiness: a runtime
   * that needs a shape checks it is listed before it sends one.
   */
  shapes?: BridgeConfinementShape[]
  defaultShape?: BridgeConfinementShape
  options?: BridgeConfinementOption[]
  /** `gaps` and `modelNotes` per shape; the top-level lists are the default's. */
  gapsByShape?: Partial<Record<BridgeConfinementShape, string[]>>
  modelNotesByShape?: Partial<Record<BridgeConfinementShape, string[]>>
}

/** One prepare or revoke call's outcome (F-44 R39, R42). */
export type BridgeWorkspacePrepareResult = {
  ready: boolean
  /** A stable id for a failure, or 'partial'; empty when none. */
  reason: string
  systemError: number
  changed: boolean
  objectsDone: number
  objectsFailed: number
  failedObjects: string[]
  /** The shape a prepare made the root ready for; absent on revoke. */
  shape?: BridgeConfinementShape
}

/** Whether a workspace root is prepared for a shape (F-44 R39). */
export type BridgeWorkspaceReadiness = {
  prepared: boolean
  /** Absent on an older host. */
  reason?: BridgeWorkspaceReadinessReason
  /** The shapes the root serves as it is now. */
  preparedShapes?: BridgeConfinementShape[]
  /** The options in force on this host. */
  options?: BridgeConfinementOption[]
}

/** What a prepare asks for beyond the root. */
export type BridgeWorkspacePrepareRequest = {
  shape?: BridgeConfinementShape
  options?: BridgeConfinementOption[]
}

/**
 * Progress of one prepare or revoke, pushed as an `onWorkspaceProgress`
 * event. `request_id` names the call it belongs to.
 */
export type BridgeWorkspaceProgress = {
  request_id: string
  done: number
  failed: number
}

export type ConfinementBridgeActionMap = {
  backend: { payload: Record<string, never>; result: BridgeConfinementBackend }
  prepare: {
    payload: { root: string } & BridgeWorkspacePrepareRequest
    result: BridgeWorkspacePrepareResult
  }
  readiness: {
    payload: { root: string; shape?: BridgeConfinementShape }
    result: BridgeWorkspaceReadiness
  }
  revoke: {
    payload: { root: string }
    result: BridgeWorkspacePrepareResult
  }
  cancelPrepare: { payload: { root: string }; result: { ok: true } }
  /** Host-pushed EVENT (never requested). */
  onWorkspaceProgress: {
    payload: BridgeWorkspaceProgress
    result: never
  }
}
