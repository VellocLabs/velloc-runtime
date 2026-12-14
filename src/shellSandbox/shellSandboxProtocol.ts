/**
 * The shell write sandbox on the runtime protocol (F-44). Clients read topic
 * `shellSandbox/status` (`manager`: it lists the person's project folders) and
 * ask `shellSandbox.setEnabled` / `setConfinement` / `prepare` / `revoke` /
 * `cancelPrepare` at `full`: each changes the user's settings file or what a folder on the host
 * lets a confined command write, which a remote client must not do.
 */
import type { ScopeMode } from '../browser/runtimeProtocol'
import type { BridgeConfinementOption, BridgeConfinementShape } from '../browser/bridge/protocol/confinement'
import { CONFINEMENT_OPTIONS, isConfinementOption, isConfinementShape } from './confinementShape'

export const SHELL_SANDBOX_CAPABILITY = 'shellSandbox'
export const SHELL_SANDBOX_STATUS_TOPIC = 'shellSandbox/status'
/** The `type` of the snapshot and of every delta. */
export const SHELL_SANDBOX_STATUS_EVENT = 'state'

export const SHELL_SANDBOX_ACTION_SCOPES = {
  setEnabled: 'full',
  setConfinement: 'full',
  prepare: 'full',
  revoke: 'full',
  cancelPrepare: 'full',
} as const satisfies Record<string, ScopeMode>
export type ShellSandboxAction = keyof typeof SHELL_SANDBOX_ACTION_SCOPES

export const WORKSPACE_READINESS_STATES = ['unprepared', 'preparing', 'ready', 'failed'] as const
export type WorkspaceReadinessState = (typeof WORKSPACE_READINESS_STATES)[number]

/** One workspace root the runtime has looked at since it started. */
export type WorkspaceReadiness = {
  root: string
  state: WorkspaceReadinessState
  /** While preparing: objects done and failed so far. */
  progress?: { done: number; failed: number }
  /** When failed: the host's reason id, and its system error code if any. */
  error?: { reason: string; systemError?: number }
  /** The person revoked it: opening the project does not prepare it again. */
  revoked?: true
  /** Sessions whose run-time was built for this root. */
  sessions?: string[]
  /** Sessions with a shell call waiting for this root to be ready. */
  waitingSessions?: string[]
  /** While preparing: the folder was prepared before, so this is no first-time change. */
  preparedBefore?: true
}

/** The backend description, as a page reads it. Ids, never prose. */
export type ShellSandboxBackendView = {
  id: string
  available: boolean
  unavailableReason?: string
  levels: string[]
  unsupportedShells: string[]
  enforcement: 'full' | 'partial'
  gaps: string[]
  confines: { writes: boolean; reads: boolean; network: boolean }
  preparation: 'persistent' | 'instant'
  /** The shapes the host can confine with; absent on a host that takes none. */
  shapes?: string[]
  /** The prepare options the host takes. */
  options?: string[]
}

/** The configured shape and options (R39a, R39b). */
export type ShellSandboxConfinement = {
  shape: BridgeConfinementShape
  /** The shape calls actually run under, when the host lists shapes; absent otherwise. */
  effectiveShape?: BridgeConfinementShape
  options: BridgeConfinementOption[]
}

/** The whole state, published on every change. `backend` is null until the host answered. */
export type ShellSandboxState = {
  enabled: boolean
  backend: ShellSandboxBackendView | null
  confinement: ShellSandboxConfinement
  workspaces: WorkspaceReadiness[]
}

export const SHELL_SANDBOX_OFF: ShellSandboxState = {
  enabled: false,
  backend: null,
  confinement: { shape: 'fence', options: [] },
  workspaces: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `{ enabled }` and nothing else. */
export function isSetEnabledPayload(value: unknown): value is { enabled: boolean } {
  return isRecord(value) && typeof value.enabled === 'boolean' && Object.keys(value).length === 1
}

/** `{ shape, options }` and nothing else: a known shape and known options, each once. */
export function isSetConfinementPayload(value: unknown): value is ShellSandboxConfinement {
  if (!isRecord(value) || Object.keys(value).length !== 2 || !isConfinementShape(value.shape)) return false
  const { options } = value
  return (
    Array.isArray(options) &&
    options.length <= CONFINEMENT_OPTIONS.length &&
    options.every(isConfinementOption) &&
    new Set(options).size === options.length
  )
}

const ROOT_LIMIT = 4096

/** `{ root }` and nothing else; the root a non-empty bounded string. */
export function isWorkspaceRootPayload(value: unknown): value is { root: string } {
  return (
    isRecord(value) &&
    typeof value.root === 'string' &&
    value.root.length > 0 &&
    value.root.length <= ROOT_LIMIT &&
    Object.keys(value).length === 1
  )
}

const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every(entry => typeof entry === 'string') ? (value as string[]) : null

function readBackend(value: unknown): ShellSandboxBackendView | null {
  if (!isRecord(value)) return null
  const { confines } = value
  const levels = stringList(value.levels)
  const unsupportedShells = stringList(value.unsupportedShells)
  const gaps = stringList(value.gaps)
  if (typeof value.id !== 'string' || typeof value.available !== 'boolean') return null
  if (!levels || !unsupportedShells || !gaps || !isRecord(confines)) return null
  if (value.enforcement !== 'full' && value.enforcement !== 'partial') return null
  if (value.preparation !== 'persistent' && value.preparation !== 'instant') return null
  if (
    typeof confines.writes !== 'boolean' ||
    typeof confines.reads !== 'boolean' ||
    typeof confines.network !== 'boolean'
  ) {
    return null
  }
  return {
    id: value.id,
    available: value.available,
    ...(typeof value.unavailableReason === 'string' && value.unavailableReason
      ? { unavailableReason: value.unavailableReason }
      : {}),
    levels,
    unsupportedShells,
    enforcement: value.enforcement,
    gaps,
    confines: { writes: confines.writes, reads: confines.reads, network: confines.network },
    preparation: value.preparation,
    ...(stringList(value.shapes) ? { shapes: stringList(value.shapes) as string[] } : {}),
    ...(stringList(value.options) ? { options: stringList(value.options) as string[] } : {}),
  }
}

/** The configured shape; a runtime that publishes none is read as the default, so a page newer than it still shows its state. */
function readConfinement(value: unknown): ShellSandboxConfinement | null {
  if (value === undefined) return { shape: 'fence', options: [] }
  if (!isRecord(value) || !isConfinementShape(value.shape) || !Array.isArray(value.options)) return null
  return {
    shape: value.shape,
    ...(isConfinementShape(value.effectiveShape) ? { effectiveShape: value.effectiveShape } : {}),
    options: value.options.filter(isConfinementOption),
  }
}

function readWorkspace(value: unknown): WorkspaceReadiness | null {
  if (!isRecord(value) || typeof value.root !== 'string') return null
  if (!(WORKSPACE_READINESS_STATES as readonly unknown[]).includes(value.state)) return null
  const out: WorkspaceReadiness = { root: value.root, state: value.state as WorkspaceReadinessState }
  const { progress, error } = value
  if (isRecord(progress) && typeof progress.done === 'number' && typeof progress.failed === 'number') {
    out.progress = { done: progress.done, failed: progress.failed }
  }
  if (isRecord(error) && typeof error.reason === 'string') {
    out.error = {
      reason: error.reason,
      ...(typeof error.systemError === 'number' ? { systemError: error.systemError } : {}),
    }
  }
  if (value.revoked === true) out.revoked = true
  const sessions = stringList(value.sessions)
  if (sessions && sessions.length > 0) out.sessions = sessions
  const waiting = stringList(value.waitingSessions)
  if (waiting && waiting.length > 0) out.waitingSessions = waiting
  if (value.preparedBefore === true) out.preparedBefore = true
  return out
}

/** A payload from the topic that is the shape a page reads, or null. */
export function readShellSandboxState(value: unknown): ShellSandboxState | null {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || !Array.isArray(value.workspaces)) return null
  const backend = value.backend === null ? null : readBackend(value.backend)
  if (value.backend !== null && !backend) return null
  const confinement = readConfinement(value.confinement)
  if (!confinement) return null
  const workspaces: WorkspaceReadiness[] = []
  for (const entry of value.workspaces) {
    const workspace = readWorkspace(entry)
    if (!workspace) return null
    workspaces.push(workspace)
  }
  return { enabled: value.enabled, backend, confinement, workspaces }
}
