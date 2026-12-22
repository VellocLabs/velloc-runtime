import { useMemo } from 'react'
import type { AssistantUiThreadProps } from './AssistantUiThreadProps'

/** The session's approval queue and its first plan, enter-plan and permission entries. */
export function useThreadApprovalQueue({
  state,
}: {
  state: AssistantUiThreadProps['state']
}) {
  const approvalQueue = state.snapshot?.approvalQueue ?? []
  const queuedPlanConfirm = useMemo(
    () => approvalQueue.find(entry => entry.toolName === 'ExitPlanMode'),
    [approvalQueue],
  )
  // Model-invoked EnterPlanMode ask ("Enter plan mode?") — its own footer
  // control (EnterPlanModeFooterControl), not the generic amber permission ask.
  const queuedEnterPlanConfirm = useMemo(
    () => approvalQueue.find(entry => entry.toolName === 'EnterPlanMode'),
    [approvalQueue],
  )
  const queuedPermissionConfirm = useMemo(
    () =>
      approvalQueue.find(
        entry =>
          entry.toolName !== 'ExitPlanMode' &&
          entry.toolName !== 'EnterPlanMode',
      ),
    [approvalQueue],
  )
  return {
    approvalQueue,
    queuedPlanConfirm,
    queuedEnterPlanConfirm,
    queuedPermissionConfirm,
  }
}
