import { useMemo } from 'react'
import type { EnterPlanApprovalContextValue } from '@/components/assistant-ui/enter-plan-approval-context'
import type { PermissionAskContextValue } from '@/components/assistant-ui/permission-ask-context'
import type { PlanPanelContextValue } from '@/components/assistant-ui/plan-panel-context'
import { resolvePlanApproval } from '@/permissions/planApproval'
import { readFolderRule } from '@/permissions/ruleText'
import { isShellTool } from '@/permissions/shellSegments'
import { shellRuleFromText } from '@/permissions/shellAskOffer'
import type { RuleEdit } from '@/permissions/ruleUpdates'
import type { PendingApproval } from '@/runtime/RuntimeTypes'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The plan-panel, enter-plan and permission-ask context values for one thread's approval queue. */
export function useThreadApprovalContexts({
  state,
  queuedPlanConfirm,
  queuedEnterPlanConfirm,
  queuedPermissionConfirm,
  submitToolResult,
  setPermissionMode,
  resolveToolUseConfirm,
  clearPlanApproval,
  rejectPlanApproval,
  onOpenPlanPanel,
}: {
  state: AssistantUiThreadProps['state']
  queuedPlanConfirm: PendingApproval | undefined
  queuedEnterPlanConfirm: PendingApproval | undefined
  queuedPermissionConfirm: PendingApproval | undefined
  submitToolResult: AssistantUiThreadProps['submitToolResult']
  setPermissionMode: AssistantUiThreadProps['setPermissionMode']
  resolveToolUseConfirm: AssistantUiThreadProps['resolveToolUseConfirm']
  clearPlanApproval: AssistantUiThreadProps['clearPlanApproval']
  rejectPlanApproval: AssistantUiThreadProps['rejectPlanApproval']
  onOpenPlanPanel: AssistantUiThreadProps['onOpenPlanPanel']
}) {
  // Per-session plan-approval state + actions for the footer plan control
  // (replaces the old top banner). The loop HALTS on the first ExitPlanMode, so
  // there is at most one entry — render the first. `resolve` clears the approval
  // first (instant dismiss) then approves / keeps planning.
  const planPanelValue = useMemo<PlanPanelContextValue>(() => {
    if (queuedPlanConfirm) {
      const pending = {
        toolCallId: queuedPlanConfirm.approvalCallId,
        request: {
          toolName: queuedPlanConfirm.toolName,
          planText:
            typeof queuedPlanConfirm.permissionResult.planText === 'string'
              ? queuedPlanConfirm.permissionResult.planText
              : '',
          planFilePath:
            typeof queuedPlanConfirm.permissionResult.planFilePath === 'string'
              ? queuedPlanConfirm.permissionResult.planFilePath
              : '',
          restoreMode: queuedPlanConfirm.permissionResult.restoreMode ?? 'default',
        },
      }
      return {
        pending,
        openPanel: onOpenPlanPanel,
        resolve: (decision, feedback) =>
          resolveToolUseConfirm?.({
            approvalCallId: queuedPlanConfirm.approvalCallId,
            behavior: decision === 'approve' ? 'allow' : 'reject',
            updatedInput:
              decision === 'approve' ? queuedPlanConfirm.input : undefined,
            feedback,
          }),
      }
    }
    const entries = state.snapshot?.pendingPlanApproval
      ? Object.entries(state.snapshot.pendingPlanApproval)
      : []
    const first = entries[0]
    const pending = first
      ? { toolCallId: first[0], request: first[1] }
      : null
    return {
      pending,
      openPanel: onOpenPlanPanel,
      resolve: pending
        ? (decision, feedback) =>
            resolvePlanApproval(
              decision,
              pending.toolCallId,
              pending.request,
              { clearPlanApproval, setPermissionMode, submitToolResult },
              feedback,
            )
        : undefined,
      // Staged after its turn ended: no turn for Stop to end, so Reject asks the runtime to cancel the call itself.
      cancelStaged:
        pending && rejectPlanApproval
          ? () => rejectPlanApproval(pending.toolCallId)
          : undefined,
    }
  }, [
    queuedPlanConfirm,
    state.snapshot?.pendingPlanApproval,
    onOpenPlanPanel,
    resolveToolUseConfirm,
    clearPlanApproval,
    rejectPlanApproval,
    setPermissionMode,
    submitToolResult,
  ])

  // Pending model-invoked EnterPlanMode ask for THIS session ("Enter plan
  // mode?"). Approve resolves the
  // suspended tool call with allow (call() then flips the mode); reject sends
  // the model a declined tool result. The dialog has no feedback field.
  const enterPlanApprovalValue = useMemo<EnterPlanApprovalContextValue>(() => {
    if (!queuedEnterPlanConfirm) return { pending: null }
    return {
      pending: { toolCallId: queuedEnterPlanConfirm.approvalCallId },
      resolve: decision =>
        resolveToolUseConfirm?.({
          approvalCallId: queuedEnterPlanConfirm.approvalCallId,
          behavior: decision === 'approve' ? 'allow' : 'reject',
          updatedInput:
            decision === 'approve' ? queuedEnterPlanConfirm.input : undefined,
        }),
    }
  }, [queuedEnterPlanConfirm, resolveToolUseConfirm])

  // Pending permission ASK (Allow/Deny/Always) for THIS session, surfaced in
  // the composer footer (PermissionAskFooterControl) instead of a top banner.
  // Resolve logic mirrors the former PermissionBanner: Deny → error result;
  // Allow-once/always → add the allow rule (always also persists) + a "granted,
  // retry" result; Allow-folder → add the directory via RuleEdit.
  const permissionAskValue = useMemo<PermissionAskContextValue>(() => {
    if (queuedPermissionConfirm) {
      const suggestedRule =
        queuedPermissionConfirm.permissionResult.suggestedRule ??
        queuedPermissionConfirm.toolName
      const alwaysRules = queuedPermissionConfirm.permissionResult.suggestedRules ?? [suggestedRule]
      const input = queuedPermissionConfirm.input
      const command =
        typeof input.command === 'string' && input.command.length > 0 ? input.command : undefined
      const description =
        typeof input.description === 'string' && input.description.trim()
          ? input.description
          : undefined
      const shell =
        command && isShellTool(queuedPermissionConfirm.toolName)
          ? { command, ...(description ? { description } : {}) }
          : undefined
      const request = {
        toolName: queuedPermissionConfirm.toolName,
        summary:
          queuedPermissionConfirm.permissionResult.summary ??
          queuedPermissionConfirm.permissionResult.message,
        suggestedRule,
        suggestedRules: alwaysRules,
        reason: queuedPermissionConfirm.permissionResult.reason,
        causes: queuedPermissionConfirm.permissionResult.causes,
        directory: queuedPermissionConfirm.permissionResult.directory,
        ...(queuedPermissionConfirm.permissionResult.sandbox
          ? { sandbox: queuedPermissionConfirm.permissionResult.sandbox }
          : {}),
        ...(queuedPermissionConfirm.permissionResult.guard
          ? { guard: queuedPermissionConfirm.permissionResult.guard }
          : {}),
        ...(shell ? { shell } : {}),
      }
      const canAllowFolder =
        request.reason === 'outside-workspace' && Boolean(request.directory)
      const rulesOffered = queuedPermissionConfirm.permissionResult.allowRulesOffered !== false
      const canAllowReadFolder =
        rulesOffered && request.reason === 'outside-read' && Boolean(request.directory)
      const canAcceptEdits = (queuedPermissionConfirm.permissionResult.suggestions ?? []).some(
        s => s.type === 'setMode' && s.mode === 'acceptEdits',
      )
      const origin = queuedPermissionConfirm.origin
      return {
        pending: {
          toolCallId: queuedPermissionConfirm.approvalCallId,
          request,
          ...(origin ? { origin: { kind: origin.kind, name: origin.name } } : {}),
        },
        canAllowFolder,
        canAllowReadFolder,
        // No rule named, nothing to keep: the dialog never falls back to the whole tool (F-13).
        canAlwaysAllow: rulesOffered && Boolean(queuedPermissionConfirm.permissionResult.suggestedRule),
        canAcceptEdits,
        resolve: async (decision, feedback, ruleText) => {
          const ruleEdits: RuleEdit[] = []
          if (decision === 'allow-folder' && request.directory) {
            ruleEdits.push({
              type: 'addDirectories',
              directories: [request.directory],
              destination: 'session',
            })
          } else if (
            (decision === 'allow-guard-folder' || decision === 'allow-guard-folder-always') &&
            request.reason === 'guardOverride' &&
            request.guard?.folder
          ) {
            ruleEdits.push({
              type: 'addGuardFolders',
              folders: [request.guard.folder],
              destination: decision === 'allow-guard-folder' ? 'session' : 'userSettings',
            })
          } else if (decision === 'accept-edits') {
            ruleEdits.push({ type: 'setMode', mode: 'acceptEdits', destination: 'session' })
          } else if (decision === 'allow-read-folder' && request.directory) {
            ruleEdits.push({
              type: 'addRules',
              behavior: 'allow',
              rules: [readFolderRule(request.directory)],
              destination: 'session',
            })
          } else if (decision === 'allow-always') {
            // An edited shell prefix replaces the suggestion; empty text keeps
            // no rule, so the call is allowed once (F-13).
            const edited = ruleText?.trim()
            if (ruleText !== undefined && edited) {
              ruleEdits.push({
                type: 'addRules',
                behavior: 'allow',
                rules: [shellRuleFromText(queuedPermissionConfirm.toolName, edited)],
                destination: 'localSettings',
              })
            } else if (ruleText === undefined) {
              ruleEdits.push({
                type: 'addRules',
                behavior: 'allow',
                rules: alwaysRules,
                destination: 'localSettings',
              })
            }
          }
          await resolveToolUseConfirm?.({
            approvalCallId: queuedPermissionConfirm.approvalCallId,
            behavior: decision === 'deny' ? 'reject' : 'allow',
            updatedInput:
              decision === 'deny' ? undefined : queuedPermissionConfirm.input,
            feedback,
            ruleEdits:
              ruleEdits.length > 0 ? ruleEdits : undefined,
          })
        },
      }
    }
    // No `pendingPermissions` branch: real asks resolve via `queuedPermissionConfirm` above;
    // an allow-and-retry would re-match the ask rule and re-prompt.
    return { pending: null }
  }, [queuedPermissionConfirm, resolveToolUseConfirm])

  return { planPanelValue, enterPlanApprovalValue, permissionAskValue }
}
