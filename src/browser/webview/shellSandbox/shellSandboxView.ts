/**
 * What the shell sandbox UI reads and calls (F-44 R39–R47). The UI never
 * reaches the host: it reads one context whose value a provider builds from
 * the runtime's published state and scoped actions. `null` renders nothing.
 */
import { createContext, useContext } from 'react'

import type {
  BridgeConfinementBackend,
  BridgeConfinementOption,
  BridgeConfinementShape,
} from '@/browser/bridge/protocol/confinement'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'

export type ShellSandboxWorkspaceState = 'unprepared' | 'preparing' | 'ready' | 'failed'

/** One project root and its readiness (R39). */
export type ShellSandboxWorkspace = {
  root: string
  state: ShellSandboxWorkspaceState
  /** Object counts while preparing. */
  progress?: { done: number; failed: number }
  /** A stable reason id when `state` is `failed`. */
  error?: string
  /** Revoked by the person: not prepared again until they ask (R46, R56). */
  revoked?: boolean
  /** Sessions whose run-time was built for this root (R41). */
  sessions?: string[]
  /** Sessions whose shell call waits for this root to be ready (R40). */
  waitingSessions?: string[]
  /** While preparing: the folder was prepared before, so the lasting-change notice is not repeated (R41). */
  preparedBefore?: boolean
}

/** The configured shape and options (R39a, R39b). */
export type ShellSandboxConfinement = {
  shape: BridgeConfinementShape
  /** The shape calls actually run under, when the host lists shapes; absent otherwise. */
  effectiveShape?: BridgeConfinementShape
  options: BridgeConfinementOption[]
}

export type ShellSandboxState = {
  /** The setting: off unless the user settings file says on. */
  enabled: boolean
  /** The host's backend description; `null` when none was reported (R6). */
  backend: BridgeConfinementBackend | null
  confinement: ShellSandboxConfinement
  workspaces: ShellSandboxWorkspace[]
}

/** Each rejects with an `Error` whose message is a reason id. */
export type ShellSandboxActions = {
  setEnabled(enabled: boolean): Promise<void>
  /** Saves the shape and options; the runtime prepares open projects again. */
  setConfinement(confinement: ShellSandboxConfinement): Promise<void>
  prepare(root: string): Promise<void>
  cancelPrepare(root: string): Promise<void>
  revoke(root: string): Promise<void>
}

export type ShellSandboxContextValue = {
  state: ShellSandboxState
  /** Absent when the connection may not change the sandbox: read-only view. */
  actions?: ShellSandboxActions
}

export const ShellSandboxContext = createContext<ShellSandboxContextValue | null>(null)

export function useShellSandbox(): ShellSandboxContextValue | null {
  return useContext(ShellSandboxContext)
}

/** Whether the backend can confine a call now (R6: no description = not available). */
export function backendAvailable(backend: BridgeConfinementBackend | null): boolean {
  return backend !== null && backend.available
}

const UNAVAILABLE_KEYS: Record<string, MessageKey> = {
  'start-refused': 'shellSandbox.unavailable.startRefused',
  'unsupported-os-version': 'shellSandbox.unavailable.unsupportedOsVersion',
  'no-backend-for-platform': 'shellSandbox.unavailable.noBackend',
}

/** The record's own entry, never an inherited name such as `toString`. */
function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/** Why the backend cannot confine, in words; an unknown id is named, never dropped (R7). */
export function unavailableText(t: TranslateFn, backend: BridgeConfinementBackend | null): string {
  const id = backend?.unavailableReason || 'no-backend-for-platform'
  const key = ownValue(UNAVAILABLE_KEYS, id)
  return key ? t(key) : t('shellSandbox.unavailable.unknown', { id })
}

const GAP_KEYS: Record<string, MessageKey> = {
  'other-prepared-workspaces': 'shellSandbox.gap.otherPreparedWorkspaces',
  'shared-low-trust-folders': 'shellSandbox.gap.sharedLowTrustFolders',
  'hard-links': 'shellSandbox.gap.hardLinks',
  'file-attributes': 'shellSandbox.gap.fileAttributes',
  'other-services': 'shellSandbox.gap.otherServices',
}

/** Gap ids that name a limit rather than a place a command can write to (R44). */
const LIMIT_GAP_KEYS: Record<string, MessageKey> = {
  'edited-permissions-close-workspace': 'shellSandbox.gap.editedPermissionsCloseWorkspace',
}

/** Whether a gap id is a limit, said in its own sentence, rather than a place left open. */
export function isLimitGap(id: string): boolean {
  return Object.hasOwn(LIMIT_GAP_KEYS, id)
}

/** The sentence for a limit gap. */
export function limitGapText(t: TranslateFn, id: string): string {
  const key = ownValue(LIMIT_GAP_KEYS, id)
  return key ? t(key) : t('shellSandbox.gap.unknown', { id })
}

/**
 * One line per gap the backend leaves open (R44); an unknown id is an unnamed
 * limit (R7). `localLowClosed`: the `deny-local-low` option is in effect, so
 * the low-trust gap no longer names AppData\LocalLow (W2b).
 */
export function gapText(t: TranslateFn, id: string, context: { localLowClosed?: boolean } = {}): string {
  if (id === 'shared-low-trust-folders' && context.localLowClosed) {
    return t('shellSandbox.gap.sharedLowTrustFoldersLocalLowClosed')
  }
  const key = ownValue(GAP_KEYS, id)
  return key ? t(key) : t('shellSandbox.gap.unknown', { id })
}

const FAILURE_KEYS: Record<string, MessageKey> = {
  'too-wide': 'shellSandbox.failure.tooWide',
  'state-dir-inside-workspace': 'shellSandbox.failure.stateDirInside',
  'record-unavailable': 'shellSandbox.failure.recordUnavailable',
  unavailable: 'shellSandbox.failure.unavailable',
  'workspace-busy': 'shellSandbox.failure.workspaceBusy',
}

/** The cause of a failed preparation or workspace action (R42). */
export function failureText(t: TranslateFn, id: string | undefined): string {
  if (!id) return t('shellSandbox.failure.unknown')
  const key = ownValue(FAILURE_KEYS, id)
  return key ? t(key) : t('shellSandbox.failure.other', { id })
}

/** A project's readiness in words: its progress while preparing, the cause of a failure, a revoke (R39, R42, R46). */
export function workspaceStatusText(t: TranslateFn, workspace: ShellSandboxWorkspace): string {
  const done = workspace.progress?.done ?? 0
  const failed = workspace.progress?.failed ?? 0
  switch (workspace.state) {
    case 'preparing':
      return failed > 0
        ? t('shellSandbox.workspace.preparingWithFailures', { done, failed })
        : t('shellSandbox.workspace.preparing', { done })
    case 'ready':
      return t('shellSandbox.workspace.ready')
    case 'failed':
      return t('shellSandbox.workspace.failed', { cause: failureText(t, workspace.error) })
    default:
      return t(workspace.revoked ? 'shellSandbox.workspace.revoked' : 'shellSandbox.workspace.unprepared')
  }
}

/** The one action a project's row offers in its state; `retry` is a preparation after a failure. */
export function workspaceAction(workspace: ShellSandboxWorkspace): 'cancelPrepare' | 'retry' | 'prepare' | 'revoke' {
  switch (workspace.state) {
    case 'preparing':
      return 'cancelPrepare'
    case 'failed':
      return 'retry'
    case 'ready':
      return 'revoke'
    default:
      return 'prepare'
  }
}

/** Shell ids the sandbox cannot confine, as the tool names the person sees. */
const SHELL_TOOL_NAMES: Record<string, string> = { bash: 'Bash', powershell: 'PowerShell' }

export function shellToolName(id: string): string {
  return SHELL_TOOL_NAMES[id] ?? id
}

/** The reason id carried by a rejected action, or undefined. */
export function reasonOf(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined
}

/** What the escalation ask shows besides the command (R24). */
export type SandboxOverrideDetails = {
  /** The model's `unconfined_reason`. */
  unconfinedReason: string
  /** The denied line of the earlier sandbox-denied result of the same command. */
  deniedLine?: string
  /** The denied line names a path inside the project: a moved-in file may be the cause. */
  insideWorkspace?: true
  /** The ask reached this client without its details: neither string is known here. */
  detailsWithheld?: true
}

/**
 * The escalation details of a pending ask whose reason is `sandboxOverride`,
 * or null for any other ask. Security: both strings come from the model's
 * call and its command's output; they are rendered as text only.
 */
export function sandboxOverrideOf(request: unknown): SandboxOverrideDetails | null {
  if (typeof request !== 'object' || request === null) return null
  const { reason, sandbox } = request as { reason?: unknown; sandbox?: unknown }
  if (reason !== 'sandboxOverride') return null
  if (typeof sandbox !== 'object' || sandbox === null) return { unconfinedReason: '', detailsWithheld: true }
  const details = sandbox as Record<string, unknown>
  const unconfinedReason = typeof details.unconfinedReason === 'string' ? details.unconfinedReason : ''
  const deniedLine = typeof details.deniedLine === 'string' && details.deniedLine ? details.deniedLine : undefined
  if (deniedLine === undefined) return { unconfinedReason }
  return { unconfinedReason, deniedLine, ...(details.insideWorkspace === true ? { insideWorkspace: true as const } : {}) }
}
