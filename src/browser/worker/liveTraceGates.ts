import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type { AgentRuntimeWorkerInitPayload } from './workerProtocol'

/**
 * The two trace gates of an init payload. A gate that is absent is not stated:
 * a page leaves a gate out until it has read the settings that decide it.
 */
export type TraceGates = Pick<AgentRuntimeWorkerInitPayload, 'logCallModel' | 'traceModelRequests'>

type LiveSession = {
  background?: boolean
  worker: Pick<AgentRuntimeWorkerHandle, 'refreshDiagnosticGates'>
}

/**
 * The newly published environment, keeping each gate the previous publish
 * stated where the new one states none: a page that has not read its settings
 * yet says nothing about a gate, and must not take it away from a runtime
 * another page already told.
 */
export function carryTraceGates<E extends TraceGates>(previous: TraceGates | null, next: E): E {
  if (!previous) return next
  const carried: TraceGates = {}
  if (next.logCallModel === undefined && previous.logCallModel !== undefined) {
    carried.logCallModel = previous.logCallModel
  }
  if (next.traceModelRequests === undefined && previous.traceModelRequests !== undefined) {
    carried.traceModelRequests = previous.traceModelRequests
  }
  return { ...next, ...carried }
}

/** `environment` without its two trace gates. */
export function withoutTraceGates<E extends TraceGates>(environment: E): E {
  const rest: Record<string, unknown> = { ...environment }
  delete rest.logCallModel
  delete rest.traceModelRequests
  return rest as E
}

/**
 * What a publish leaves in the runtime: the published environment with the
 * gates it does not state carried over, and whether it differs from the
 * previous one in its trace gates only. A page publishes a second time when
 * it has read its settings, and that publish changes nothing else.
 */
export function takePublishedEnvironment<E extends TraceGates>(
  previous: E | null,
  published: E,
): { environment: E; gatesOnly: boolean } {
  const gatesOnly =
    previous !== null &&
    JSON.stringify(withoutTraceGates(previous)) === JSON.stringify(withoutTraceGates(published))
  return { environment: carryTraceGates(previous, published), gatesOnly }
}

/**
 * After a publish, let every session a client shows follow the published
 * gates for the gates its own init left unstated.
 *
 * Contract: a background session (a sub-agent, a teammate, a headless run) is
 * left alone, so it never takes the call-model trace.
 */
export function refreshTraceGates(sessions: Iterable<LiveSession>): void {
  for (const session of sessions) {
    if (session.background) continue
    session.worker.refreshDiagnosticGates?.()
  }
}
