import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCallModelLogEnabled, setCallModelEmitter, setCallModelLogEnabled } from '../engine/turn/callModelTrace'
import { isModelUploadTraceEnabled, setModelUploadTraceEnabled } from '../engine/turn/modelTrace'
import { AgentRuntimeDiagnostics } from '../browser/worker/AgentRuntimeDiagnostics'
import type { RuntimeScope } from '../browser/worker/agentRuntimeScope'
import {
  carryTraceGates,
  refreshTraceGates,
  takePublishedEnvironment,
  withoutTraceGates,
  type TraceGates,
} from '../browser/worker/liveTraceGates'
import type { AgentRuntimeWorkerInitPayload } from '../browser/worker/workerProtocol'

describe('carryTraceGates', () => {
  it('keeps a gate the previous publish stated when the new one states none', () => {
    const next = carryTraceGates<TraceGates & { cwd: string }>(
      { logCallModel: true, traceModelRequests: false },
      { cwd: '/w' },
    )
    expect(next).toEqual({ cwd: '/w', logCallModel: true, traceModelRequests: false })
  })

  it('takes a gate the new publish states, on or off', () => {
    const next = carryTraceGates({ logCallModel: true, traceModelRequests: true }, { logCallModel: false })
    expect(next).toEqual({ logCallModel: false, traceModelRequests: true })
  })

  it('carries nothing from no publish, and adds no key for a gate nobody stated', () => {
    expect(carryTraceGates(null, { traceModelRequests: true })).toEqual({ traceModelRequests: true })
    expect(Object.keys(carryTraceGates({}, {}))).toEqual([])
  })
})

describe('takePublishedEnvironment', () => {
  type Env = TraceGates & { cwd: string; hostManifest?: { tools: string[] } }
  const env: Env = { cwd: '/w', hostManifest: { tools: ['Read'] } }

  it('a first publish is not a gates-only one', () => {
    expect(takePublishedEnvironment<Env>(null, { ...env, traceModelRequests: true })).toEqual({
      environment: { ...env, traceModelRequests: true },
      gatesOnly: false,
    })
  })

  // The second publish of a page boot: the same environment, now with the
  // gates the settings decided.
  it('a publish that differs in its trace gates only says so, and carries nothing it states', () => {
    const taken = takePublishedEnvironment<Env>(
      { ...env, logCallModel: true },
      { ...env, logCallModel: false, traceModelRequests: false },
    )
    expect(taken.gatesOnly).toBe(true)
    expect(taken.environment).toEqual({ ...env, logCallModel: false, traceModelRequests: false })
  })

  it('the same environment published again is gates-only too, and keeps the stated gates', () => {
    const taken = takePublishedEnvironment<Env>({ ...env, traceModelRequests: true }, { ...env })
    expect(taken.gatesOnly).toBe(true)
    expect(taken.environment).toEqual({ ...env, traceModelRequests: true })
  })

  it('a publish that changes anything else is not gates-only', () => {
    const next: Env = { cwd: '/w', hostManifest: { tools: ['Read', 'Grep'] }, traceModelRequests: true }
    expect(takePublishedEnvironment<Env>({ ...env, traceModelRequests: true }, next).gatesOnly).toBe(false)
    expect(takePublishedEnvironment<Env>({ ...env }, { ...env, cwd: '/other' }).gatesOnly).toBe(false)
  })
})

describe('withoutTraceGates', () => {
  it('drops the two gates and nothing else, without touching its input', () => {
    const input = { cwd: '/w', logCallModel: true, traceModelRequests: false }
    expect(withoutTraceGates(input)).toEqual({ cwd: '/w' })
    expect(input).toEqual({ cwd: '/w', logCallModel: true, traceModelRequests: false })
  })
})

describe('refreshTraceGates', () => {
  it('refreshes every session a client shows and leaves a background session alone', () => {
    const shown = { worker: { refreshDiagnosticGates: vi.fn() } }
    const background = { background: true, worker: { refreshDiagnosticGates: vi.fn() } }
    refreshTraceGates([shown, background])
    expect(shown.worker.refreshDiagnosticGates).toHaveBeenCalledTimes(1)
    expect(background.worker.refreshDiagnosticGates).not.toHaveBeenCalled()
  })

  it('skips a worker that takes no refresh', () => {
    expect(() => refreshTraceGates([{ worker: {} }])).not.toThrow()
  })
})

describe('AgentRuntimeDiagnostics', () => {
  let published: TraceGates | null = null
  const scopes: RuntimeScope[] = []
  const scopeOf = () => {
    const scope = {} as RuntimeScope
    scopes.push(scope)
    return scope
  }
  const payloadOf = (gates: TraceGates) => ({ cwd: '/w', ...gates }) as AgentRuntimeWorkerInitPayload
  const diagnosticsOf = () => new AgentRuntimeDiagnostics(() => {}, () => published)

  afterEach(() => {
    published = null
    // The call-model trace is a stack of leases shared by the realm: give
    // every lease back, so one test's lease cannot answer for the next.
    for (const scope of scopes.splice(0)) scope.callModelTraceDispose?.()
    setModelUploadTraceEnabled(false)
    setCallModelEmitter(undefined)
    setCallModelLogEnabled(false)
  })

  it('takes the gates a payload states, whatever was published', () => {
    published = { logCallModel: true, traceModelRequests: true }
    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({ logCallModel: false, traceModelRequests: false }), scopeOf())
    expect(isModelUploadTraceEnabled()).toBe(false)
    expect(isCallModelLogEnabled()).toBe(false)

    published = { logCallModel: false, traceModelRequests: false }
    diagnostics.apply(payloadOf({ logCallModel: true, traceModelRequests: true }), scopeOf())
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(true)
  })

  // A page sends its init before it has read the settings that decide the
  // gates: it states none, and the session takes what the runtime was told.
  it('takes the published gate for a gate the payload does not state', () => {
    published = { logCallModel: true, traceModelRequests: true }
    diagnosticsOf().apply(payloadOf({}), scopeOf())
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(true)
  })

  it('leaves a gate off when neither the payload nor a publish states it', () => {
    const scope = scopeOf()
    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({ logCallModel: true, traceModelRequests: true }), scope)
    diagnostics.apply(payloadOf({}), scope)
    expect(isModelUploadTraceEnabled()).toBe(false)
    expect(isCallModelLogEnabled()).toBe(false)
  })

  it('a refresh turns on, and off again, the gates the last payload left unstated', () => {
    const scope = scopeOf()
    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({}), scope)
    expect(isModelUploadTraceEnabled()).toBe(false)

    // The settings flags arrived and were published.
    published = { logCallModel: true, traceModelRequests: true }
    diagnostics.refresh(scope)
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(true)

    published = { logCallModel: false, traceModelRequests: false }
    diagnostics.refresh(scope)
    expect(isModelUploadTraceEnabled()).toBe(false)
    expect(isCallModelLogEnabled()).toBe(false)
  })

  it('a refresh never changes a gate the last payload stated', () => {
    const scope = scopeOf()
    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({ logCallModel: true, traceModelRequests: true }), scope)
    published = { logCallModel: false, traceModelRequests: false }
    diagnostics.refresh(scope)
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(true)

    // A background session states its call-model gate off and keeps it off.
    const background = scopeOf()
    const backgroundDiagnostics = diagnosticsOf()
    backgroundDiagnostics.apply(payloadOf({ logCallModel: false }), background)
    published = { logCallModel: true }
    backgroundDiagnostics.refresh(background)
    expect(background.callModelTraceDispose).toBeUndefined()
  })

  it('a refresh does nothing before an init, and nothing when no publish states the gate', () => {
    published = { logCallModel: true, traceModelRequests: true }
    const scope = scopeOf()
    diagnosticsOf().refresh(scope)
    expect(isModelUploadTraceEnabled()).toBe(false)
    expect(scope.callModelTraceDispose).toBeUndefined()

    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({}), scope)
    expect(isModelUploadTraceEnabled()).toBe(true)
    // Another page published without having read its settings yet.
    published = {}
    diagnostics.refresh(scope)
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(true)
  })

  it('a refresh without a runtime scope sets the realm gate only', () => {
    const diagnostics = diagnosticsOf()
    diagnostics.apply(payloadOf({}), null)
    published = { logCallModel: true, traceModelRequests: true }
    diagnostics.refresh(null)
    expect(isModelUploadTraceEnabled()).toBe(true)
    expect(isCallModelLogEnabled()).toBe(false)
  })
})
