import { createContext, useContext } from 'react'
import type { ApprovalOrigin, PendingPermissionRequest } from '@/runtime/RuntimeTypes'

/**
 * Carries a session's pending permission ask down to the footer control. Per-session:
 * a background session's pending ask must not surface in the active session's footer.
 */
export type ApprovalPick =
  | 'deny'
  | 'allow-once'
  | 'allow-always'
  | 'allow-folder'
  | 'allow-read-folder'
  | 'accept-edits'
  /** A write-guard ask: let the guard allow the refused folder, for the session or in settings (F-45 G27). */
  | 'allow-guard-folder'
  | 'allow-guard-folder-always'

/** A shell ask's own detail: the line to show and what it does. */
export type PermissionAskShell = {
  command: string
  description?: string
}

/** The engine's pending entry, plus what only a shell ask carries. */
export type PermissionAskRequest = PendingPermissionRequest & { shell?: PermissionAskShell }

export type PermissionAskEntry = {
  toolCallId: string
  request: PermissionAskRequest
  /** Who started the ask, when a sub-agent, fork or teammate did (F-13). */
  origin?: Pick<ApprovalOrigin, 'kind' | 'name'>
}

export type PermissionAskContextValue = {
  /** This session's pending permission ask (the first/only entry), or null. */
  pending?: PermissionAskEntry | null
  /**
   * Resolve it. Deny → error result; Allow* → grant + "retry" result. The
   * optional `feedback` is free-text the user types to steer the model (spec
   * 5-10-3 "tab-to-amend"): on deny it becomes the rejection note, on
   * allow it's appended so the model knows what to do differently.
   * `ruleText` overrides the offered rule for an allow-always of a shell ask
   * whose prefix the user edited; empty text keeps no rule.
   */
  resolve?: (decision: ApprovalPick, feedback?: string, ruleText?: string) => void | Promise<void>
  /** Whether the "Allow this folder" affordance applies (outside-workspace
   *  ask + a directory + an applyPermissionUpdate handler). */
  canAllowFolder?: boolean
  /** Whether "Allow reading this folder" applies (an outside-read ask with a
   *  directory). */
  canAllowReadFolder?: boolean
  /** Whether "Always allow" applies; `false` when no allow rule can be added. */
  canAlwaysAllow?: boolean
  /** Whether the switch to acceptEdits for this session applies (the ask
   *  offers it: the session is in the default or plan mode). */
  canAcceptEdits?: boolean
}

export const PermissionAskContext = createContext<PermissionAskContextValue>({})

export function usePermissionAsk(): PermissionAskContextValue {
  return useContext(PermissionAskContext)
}
