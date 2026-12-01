import { getSessionTracer } from '../../utils/sessionTrace'
import { installCallModelTraceEmitter } from './agentRuntimeBootstrap'
import { setModelUploadTraceEnabled } from '../../engine/turn/modelTrace'
import { setWorkerLogCaptureSource } from '../../utils/workerLogBuffer'
import type { RuntimeScope } from './agentRuntimeScope'
import type { TraceGates } from './liveTraceGates'
import type { AgentRuntimeWorkerInitPayload } from './workerProtocol'

/**
 * Applies diagnostic gates to the persistent worker realm and owns the current
 * runtime scope's call-model trace lease.
 * Contract: a gate a payload does not state is the one last published to the
 * runtime (`publishedGates`); with neither, the gate is off. `refresh` follows
 * a later publish for the gates the last payload left unstated, and only for
 * those: a gate a payload stated stays as stated.
 */
export class AgentRuntimeDiagnostics {
  private lastStated: TraceGates | null = null

  constructor(
    private readonly emitCallModelLog: (message: string) => void,
    private readonly publishedGates: () => TraceGates | null = () => null,
  ) {}

  apply(
    payload: AgentRuntimeWorkerInitPayload,
    scope: RuntimeScope | null,
  ): void {
    this.lastStated = {
      logCallModel: payload.logCallModel,
      traceModelRequests: payload.traceModelRequests,
    }
    const published = this.publishedGates()
    this.setRealmTrace((payload.traceModelRequests ?? published?.traceModelRequests) === true)
    if (scope) {
      this.setCallModelTrace(scope, (payload.logCallModel ?? published?.logCallModel) === true)
    }
  }

  refresh(scope: RuntimeScope | null): void {
    const stated = this.lastStated
    const published = this.publishedGates()
    if (!stated || !published) return
    if (stated.traceModelRequests === undefined && published.traceModelRequests !== undefined) {
      this.setRealmTrace(published.traceModelRequests === true)
    }
    if (scope && stated.logCallModel === undefined && published.logCallModel !== undefined) {
      this.setCallModelTrace(scope, published.logCallModel === true)
    }
  }

  private setRealmTrace(enabled: boolean): void {
    setModelUploadTraceEnabled(enabled)
    getSessionTracer().setEnabled(enabled)
    setWorkerLogCaptureSource('tracer', enabled)
  }

  private setCallModelTrace(scope: RuntimeScope, enabled: boolean): void {
    if (enabled && !scope.callModelTraceDispose) {
      scope.callModelTraceDispose = installCallModelTraceEmitter(
        this.emitCallModelLog,
      )
    } else if (!enabled && scope.callModelTraceDispose) {
      scope.callModelTraceDispose()
      scope.callModelTraceDispose = undefined
    }
  }
}
