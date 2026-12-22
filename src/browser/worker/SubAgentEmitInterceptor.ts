/** Contract: records what a live sub-agent run's worker sends (stream, file changes, terminal signals) and routes its bridge requests; never finalizes the run. */
import type { AgentWorkerOutboundMessage } from './workerProtocol'
import type { SubAgentRunState } from './taskTypes'
import { routedViaOfRow } from '../../models/drivers/providerRouter'
import type { SubAgentHost } from './subAgentHost'

export class SubAgentEmitInterceptor {
  constructor(
    private readonly host: SubAgentHost,
    private readonly agentTask: (id: string) => SubAgentRunState | undefined,
    private readonly notifyChanges: (spawnerSessionId: string) => void,
  ) {}

  /**
   * Background sub-agent interception (worker-hosted Agent tool). Mirrors the
   * headless interceptor: accumulate stream events for final-text extraction,
   * RECORD terminal signals (the single finalizer in the
   * submitAndWait path consumes them), still route bridge requests so
   * the sub-agent's model / fs.* requests reach the host. No ports → no broadcast.
   * Returns false when the session is not a live sub-agent run.
   */
  interceptEmit(
    sessionId: string,
    message: AgentWorkerOutboundMessage,
  ): boolean {
    const subAgentState = this.agentTask(sessionId)
    if (!subAgentState) return false
    if (message.type === 'worker.stream') {
      const event = (message.payload as { event?: unknown })?.event
      if (event !== undefined) {
        subAgentState.messages.push(event)
        const via = routedViaOfRow(event)
        if (via) subAgentState.servedBy = via
        // Liveness (G5): record activity so TaskOutput/AgentList can show the
        // run is making progress (and how long since the last update).
        subAgentState.lastActivityAt = Date.now()
        // Push the bumped update count to the human-facing
        // Background Tasks drawer (UI-F1) — coalesced by scheduleSummary, so
        // a burst of stream events flushes at most once per SUMMARY_COALESCE_MS.
        this.host.scheduleSummary()
      }
    } else if (message.type === 'worker.turnDiffHistory') {
      const full = message.payload.full
      if (full) {
        subAgentState.changes = full
        this.notifyChanges(subAgentState.spawnerSessionId)
      }
    } else if (message.type === 'worker.completed') {
      // Mark only — the submitAndWait resolution path
      // (`runSubAgentTurn`) settles for this same turn and finalizes exactly
      // once, so the emit path can never reap the session mid-unwind.
      subAgentState.completed = true
    } else if (message.type === 'worker.error') {
      // Record for the single finalizer to consume. First error wins — a
      // cascade of follow-on errors must not overwrite the root cause.
      subAgentState.completed = true
      if (subAgentState.emitErrorSummary === undefined) {
        const payload = message.payload as { code?: string; message?: string }
        subAgentState.emitErrorSummary = `Sub-agent failed: ${payload?.code ?? 'unknown'} — ${payload?.message ?? ''}`
      }
    }
    if (message.type === 'worker.bridgeRequest') {
      this.host.routeBridgeRequest(sessionId, message.payload)
    }
    return true
  }
}
