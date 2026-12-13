// `confinement` capability (F-44): the host's confinement backend and the
// workspace operations. The runtime decides the level; the host carries it
// out.

export type BridgeConfinementLevel = 'none' | 'read-only' | 'workspace-write'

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
}

/** Whether a workspace root is prepared (F-44 R39). */
export type BridgeWorkspaceReadiness = { prepared: boolean }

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
    payload: { root: string }
    result: BridgeWorkspacePrepareResult
  }
  readiness: {
    payload: { root: string }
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
