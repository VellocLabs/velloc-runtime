/** Permission-rule and plan-approval frames of an `AgentRuntimeWorker`. */

import type { AgentRuntimeWorker } from './AgentRuntimeWorker'
import type { AgentWorkerInboundMessage } from './workerProtocol'
import { ABORTED_CONFIRM_FEEDBACK } from './AgentPermissionCoordinator'
import { TERMINAL_ABORTED } from '../../runtime/VercelModelConstants'
import { confirmRejectionMessage } from '../../toolkit/run/toolPermissionGate'
import { CANCELLED_CALL_TEXT } from '../../engine/turnRows'

/** `worker.addPermissionRule`. */
export async function onAddPermissionRule(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.addPermissionRule' }>,
): Promise<void> {
  const { rule, toolCallId, persist } = message.payload
  await this.runWithRuntime(
    () =>
      this.scopePermissions.addAllowRule(rule, toolCallId, persist),
    { emitStateAfter: true },
  )
  return
}

/** `worker.applyPermissionUpdate`. */
export async function onApplyPermissionUpdate(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.applyPermissionUpdate' }>,
): Promise<void> {
  const { update, toolCallId } = message.payload
  await this.runWithRuntime(
    () => this.scopePermissions.applyUpdate(update, toolCallId),
    { emitStateAfter: true },
  )
  return
}

/** `worker.setSkipDangerousMode`. */
export async function onSetSkipDangerousMode(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.setSkipDangerousMode' }>,
): Promise<void> {
  await this.runWithRuntime(
    () =>
      this.scopePermissions.persistSkipDangerousMode(
        message.payload.value,
      ),
    { emitStateAfter: true },
  )
  return
}

/** `worker.clearPlanApproval`. */
export async function onClearPlanApproval(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.clearPlanApproval' }>,
): Promise<void> {
  await this.runWithRuntime(
    runtime => {
      // The answer would be lost: the record takes none.
      if (this.recordUnreadable) return
      // Clear the pending plan approval AUTHORITATIVELY and immediately
      // emit a fresh snapshot, so the plan-approval control dismisses
      // before the follow-up implementation turn completes.
      runtime.engine.clearPendingPlanApproval(
        message.payload?.toolCallId,
      )
      // The page sends this AHEAD of the approve / reject tool result
      // (resolvePlanApproval). With the record gone the halt gate would
      // open, and a turn held under the halt would start before the
      // answer; keep it closed until that answer dispatches.
      this.turns.holdForAnswer()
    },
    { emitStateAfter: true },
  )
  return
}

/** `worker.rejectPlanApproval`. */
export async function onRejectPlanApproval(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.rejectPlanApproval' }>,
): Promise<void> {
  await this.runWithRuntime(
    async runtime => {
      // A running turn is ended by `worker.interrupt`; this is only for a halt whose turn is over.
      if (this.turns.isBusy() || this.recordUnreadable) return
      // The answer a Reject during the turn gives: the gate's text for a confirmation aborted by Stop.
      const answer = confirmRejectionMessage('abort', ABORTED_CONFIRM_FEEDBACK, CANCELLED_CALL_TEXT)
      const cancelled = await runtime.engine.cancelStagedPlanApproval(message.payload.toolCallId, answer)
      if (!cancelled) return
      await this.scopePermissions.clearPendingPlanApprovalMarker(message.payload.toolCallId)
      this.scopeRecovery.setTerminalState(TERMINAL_ABORTED, Date.now())
      // The same queue clean-up as Stop, then the idle flush the cleared halt was holding back.
      this.turns.clearForInterrupt()
      this.turns.haltCleared()
    },
    { emitStateAfter: true },
  )
  return
}
