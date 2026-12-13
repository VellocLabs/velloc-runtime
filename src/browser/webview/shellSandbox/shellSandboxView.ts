/**
 * What the shell sandbox UI reads and calls (F-44 R39–R47). The UI never
 * reaches the host: it reads one context whose value a provider builds from
 * the runtime's published state and scoped actions. `null` renders nothing.
 */
import { createContext, useContext } from 'react'

import type { BridgeConfinementBackend } from '@/browser/bridge/protocol/confinement'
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
  /** Revoked by the person: not prepared again when the project opens (R46). */
  revoked?: boolean
  /** Sessions whose shell call waits for this root to be ready (R40). */
  waitingSessions?: string[]
}

export type ShellSandboxState = {
  /** `shellSandbox.enabled` from the user settings file. */
  enabled: boolean
  /** The host's backend description; `null` when none was reported (R6). */
  backend: BridgeConfinementBackend | null
  workspaces: ShellSandboxWorkspace[]
}

/** Each rejects with an `Error` whose message is a reason id. */
export type ShellSandboxActions = {
  setEnabled(enabled: boolean): Promise<void>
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

/** Why the backend cannot confine, in words; an unknown id is named, never dropped (R7). */
export function unavailableText(t: TranslateFn, backend: BridgeConfinementBackend | null): string {
  const id = backend?.unavailableReason || 'no-backend-for-platform'
  const key = UNAVAILABLE_KEYS[id]
  return key ? t(key) : t('shellSandbox.unavailable.unknown', { id })
}

const GAP_KEYS: Record<string, MessageKey> = {
  'other-prepared-workspaces': 'shellSandbox.gap.otherPreparedWorkspaces',
  'shared-low-trust-folders': 'shellSandbox.gap.sharedLowTrustFolders',
  'hard-links': 'shellSandbox.gap.hardLinks',
}

/** One line per gap the backend leaves open (R44); an unknown id is an unnamed limit (R7). */
export function gapText(t: TranslateFn, id: string): string {
  const key = GAP_KEYS[id]
  return key ? t(key) : t('shellSandbox.gap.unknown', { id })
}

const FAILURE_KEYS: Record<string, MessageKey> = {
  'too-wide': 'shellSandbox.failure.tooWide',
  unavailable: 'shellSandbox.failure.unavailable',
  'workspace-busy': 'shellSandbox.failure.workspaceBusy',
  cancelled: 'shellSandbox.failure.cancelled',
}

/** The cause of a failed preparation or workspace action (R42). */
export function failureText(t: TranslateFn, id: string | undefined): string {
  if (!id) return t('shellSandbox.failure.unknown')
  const key = FAILURE_KEYS[id]
  return key ? t(key) : t('shellSandbox.failure.other', { id })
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
  return deniedLine === undefined ? { unconfinedReason } : { unconfinedReason, deniedLine }
}
