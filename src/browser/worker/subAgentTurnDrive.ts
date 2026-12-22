/** Contract: drives a booted sub-agent run's turns and computes each turn's terminal result; never finalizes the run. */
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type {
  AgentRuntimeWorkerInitPayload,
  AgentWorkerInboundMessage,
} from './workerProtocol'
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import type { SubAgentRunState } from './taskTypes'
import { extractFinalAssistantText } from './taskProjection'

/**
 * Drive a sub-agent run's init + single turn and compute its terminal
 * result. NEVER finalizes — the caller owns the single
 * `finalizeSubAgentRun` call site. A `worker.error` recorded by the emit
 * interceptor outranks a clean-looking settle.
 */
export async function runSubAgentTurn(
  worker: AgentRuntimeWorkerHandle,
  sessionId: string,
  initPayload: AgentRuntimeWorkerInitPayload,
  state: SubAgentRunState,
): Promise<{ status: 'success' | 'error' | 'stopped'; summary: string }> {
  try {
    await worker.receiveFrame({
      type: 'worker.init',
      sessionId,
      payload: initPayload,
    } as SessionWorkerInboundMessage)
  } catch (err) {
    return {
      status: 'error',
      summary: err instanceof Error ? err.message : String(err),
    }
  }

  return submitTurn(worker, state, state.prompt, 'user')
}

/** Drive one turn of a booted run and compute its terminal result. */
export async function submitTurn(
  worker: AgentRuntimeWorkerHandle,
  state: SubAgentRunState,
  prompt: string,
  source: 'user' | 'task_delivery',
): Promise<{ status: 'success' | 'error' | 'stopped'; summary: string }> {
  try {
    const result = worker.submitAndWait
      ? await worker.submitAndWait(
          { type: 'worker.submitMessage', payload: { prompt } } as Extract<AgentWorkerInboundMessage, { type: 'worker.submitMessage' }>,
          source,
        )
      : { status: 'completed' as const }

    if (result.status === 'failed') {
      return { status: 'error', summary: result.message }
    }
    if (result.status === 'aborted') {
      return {
        status: 'stopped',
        summary: extractFinalAssistantText(state.messages),
      }
    }
  } catch (err) {
    return {
      status: 'error',
      summary: err instanceof Error ? err.message : String(err),
    }
  }

  // Turn settled as completed. A worker.error the emit interceptor
  // recorded mid-run outranks the clean settle — the run surfaced an
  // error the parent must see (the removed emit-path finalize used to
  // report it immediately; it is now reported once, here).
  if (state.emitErrorSummary !== undefined) {
    return { status: 'error', summary: state.emitErrorSummary }
  }
  return {
    status: 'success',
    summary: extractFinalAssistantText(state.messages),
  }
}
