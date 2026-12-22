import { useMemo, useRef, useEffect, type ActionDispatch } from 'react'
import { dropPlanFeedbackDraft } from '@/components/assistant-ui/planFeedbackDrafts'
import { hasPane, closePane, panesIn, type SidePaneKind, type SessionPaneRecord } from './layout/paneLayout'
import { createPlanAutoOpenGate } from './planAutoOpenGate'
import type { BrowserRuntimeClientState } from './browserRuntimeClientState'
import type { RightPanelPresenceEvent } from './layout/rightPanelPresence'
import type { OpenSidePane } from './openSidePane'

export interface ShellPlanPaneInputs {
  activeSessionId: string
  presentRightPanel: ActionDispatch<[event: RightPanelPresenceEvent]>
  activeState: BrowserRuntimeClientState
  updatePaneRecord: (fn: (prev: SessionPaneRecord) => SessionPaneRecord, sessionId?: string) => void
  openSidePane: OpenSidePane
}

/** The active session's pending plan approval and the Plan pane that follows it: opened on a new plan, closed once it resolves. */
export function useShellPlanPane({
  activeSessionId, presentRightPanel, activeState, updatePaneRecord, openSidePane,
}: ShellPlanPaneInputs) {
  const activeQueuedPlanConfirm = useMemo(
    () =>
      activeState.snapshot?.approvalQueue?.find(
        entry => entry.toolName === 'ExitPlanMode',
      ) ?? null,
    [activeState.snapshot?.approvalQueue],
  )
  const activePlanEntry = useMemo(() => {
    if (activeQueuedPlanConfirm) {
      return {
        toolCallId: activeQueuedPlanConfirm.approvalCallId,
        request: {
          toolName: activeQueuedPlanConfirm.toolName,
          planText:
            typeof activeQueuedPlanConfirm.permissionResult.planText === 'string'
              ? activeQueuedPlanConfirm.permissionResult.planText
              : '',
          planFilePath:
            typeof activeQueuedPlanConfirm.permissionResult.planFilePath ===
            'string'
              ? activeQueuedPlanConfirm.permissionResult.planFilePath
              : '',
          restoreMode:
            activeQueuedPlanConfirm.permissionResult.restoreMode ?? 'default',
        },
      }
    }
    const pending = activeState.snapshot?.pendingPlanApproval
    const first = pending ? Object.entries(pending)[0] : undefined
    return first ? { toolCallId: first[0], request: first[1] } : null
  }, [
    activeQueuedPlanConfirm,
    activeState.snapshot?.pendingPlanApproval,
  ])
  // The Plan pane closes once its approval resolves (a plan gives way to
  // none in the same session), and that plan's feedback draft goes with it; a session restored with a Plan pane and no
  // plan keeps it. The close is DEFERRED a tick: a session switch / snapshot
  // refetch can make `activePlanEntry` momentarily null and resolve back to
  // a real plan on the next render — the cleanup cancels the pending close.
  const lastPlanRef = useRef<{ sessionId: string; toolCallId: string | null }>({
    sessionId: '',
    toolCallId: null,
  })
  useEffect(() => {
    const last = lastPlanRef.current
    const toolCallId = activePlanEntry?.toolCallId ?? null
    lastPlanRef.current = { sessionId: activeSessionId, toolCallId }
    if (toolCallId !== null || last.sessionId !== activeSessionId || last.toolCallId === null) return
    const goneToolCallId = last.toolCallId
    const id = window.setTimeout(() => {
      dropPlanFeedbackDraft(goneToolCallId)
      updatePaneRecord(r => {
        if (!hasPane(r.layout, 'plan')) return r
        const next = closePane(r, 'plan')
        const remaining = panesIn(next.layout)
        presentRightPanel({ type: 'planClosed', nextView: remaining[0] ?? null })
        return next
      }, activeSessionId)
    }, 0)
    return () => window.clearTimeout(id)
  }, [activePlanEntry, activeSessionId, updatePaneRecord])
  // Auto-open the Plan pane when a NEW pending plan approval arrives (mirrors
  // the file/diff-click auto-open) so the user sees the plan without having to
  // press "View plan". Gate semantics (per-session keying, never re-opening
  // the same pending plan, never clearing on null) live in
  // `createPlanAutoOpenGate` — see its doc.
  const planAutoOpenGateRef = useRef(createPlanAutoOpenGate())
  // Set by useShellLayoutFrame once the layout is known: reports a pane the agent opened.
  const agentOpenRightPanelRef = useRef<(view: SidePaneKind) => void>(() => {})
  useEffect(() => {
    if (
      !planAutoOpenGateRef.current(activeSessionId, activePlanEntry?.toolCallId)
    ) {
      return
    }
    agentOpenRightPanelRef.current('plan')
    openSidePane('plan', { foreground: false })
  }, [activePlanEntry, activeSessionId, openSidePane])
  return {
    activePlanEntry, agentOpenRightPanelRef,
  }
}
