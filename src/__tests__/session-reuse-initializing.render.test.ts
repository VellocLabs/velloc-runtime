// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { BrowserWorkerClientTransport } from '../browser/webview/BrowserRuntimeClient'
import { useMultiSessionClients } from '../browser/webview/useMultiSessionClients'
import type {
  AgentRuntimeWorkerSnapshot,
  AgentWorkerInboundMessage,
} from '../browser/worker/workerProtocol'

const SESSION = 'session-a'
const ACTIVE = 'session-other'

function snapshot(sessionId: string): AgentRuntimeWorkerSnapshot {
  return {
    initialized: true,
    sessionId,
    cwd: '/workspace',
    currentProviderId: 'demo',
    activeModelId: 'mock',
    currentSelection: { providerId: 'demo', modelId: 'mock' },
    modelCatalog: null,
    availableModels: ['mock'],
    toolNames: [],
    commandNames: [],
    messageCount: 0,
    isBusy: false,
    isStopping: false,
    pendingBridgeRequestIds: [],
  }
}

function deferredWorker() {
  const listeners = new Set<(message: unknown) => void>()
  const initPayloads: Array<Record<string, unknown>> = []
  const createWorkerTransport = (): BrowserWorkerClientTransport => ({
    async postMessage(message: AgentWorkerInboundMessage) {
      if (message.type === 'worker.init') initPayloads.push({ ...message.payload })
    },
    addMessageListener(listener) {
      listeners.add(listener as (message: unknown) => void)
      return () => listeners.delete(listener as (message: unknown) => void)
    },
  })
  const ready = (sessionId: string) => {
    for (const listener of listeners) listener({ type: 'worker.ready', payload: snapshot(sessionId) })
  }
  const sessionInits = () => initPayloads.filter(init => init.sessionId === SESSION)
  return { createWorkerTransport, initPayloads, sessionInits, ready }
}

function mountClients(worker: ReturnType<typeof deferredWorker>, launched = false) {
  return renderHook(() =>
    useMultiSessionClients({
      activeSessionId: ACTIVE,
      mountedSessionIds: [SESSION],
      createWorkerTransport: worker.createWorkerTransport,
      hostBridgeTransport: {
        async request(request) {
          return { id: request.id, route: request.route, ok: true, result: {} as never }
        },
      },
      createInitPayload: sessionId => ({
        cwd: '/workspace',
        sessionId,
        ...(launched && sessionId === SESSION ? { startFromLastChoice: true } : {}),
      }),
    }),
  )
}

const flush = () => act(async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
})

describe('useMultiSessionClients — launcher reuse of a starting session (F-17)', () => {
  it('keeps a mounted empty session whose client is still starting reusable', async () => {
    const worker = deferredWorker()
    const { result } = mountClients(worker)
    await flush()
    expect(worker.sessionInits(), 'the mounted session starts once').toHaveLength(1)
    expect(result.current.isSessionInUse(SESSION), 'a client still starting is empty').toBe(false)
  })

  it('re-inits a starting session from the last choice once it settles', async () => {
    const worker = deferredWorker()
    const { result } = mountClients(worker)
    await flush()

    let accepted = false
    act(() => {
      accepted = result.current.reapplyLastChoice(SESSION)
    })
    await flush()
    expect(accepted, 'the reuse is accepted').toBe(true)
    expect(worker.sessionInits(), 'no second init races the first start').toHaveLength(1)

    await act(async () => {
      worker.ready(SESSION)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(worker.sessionInits()).toHaveLength(2)
    expect(worker.sessionInits()[1]).toMatchObject({ forceReinit: true, startFromLastChoice: true })
  })

  it('leaves a starting session that already takes the last choice alone', async () => {
    const worker = deferredWorker()
    const { result } = mountClients(worker, true)
    await flush()
    expect(worker.sessionInits()).toHaveLength(1)

    let accepted = false
    act(() => {
      accepted = result.current.reapplyLastChoice(SESSION)
    })
    await flush()
    await act(async () => {
      worker.ready(SESSION)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(accepted, 'the reuse is accepted').toBe(true)
    expect(worker.sessionInits(), 'the first start already applies the last choice').toHaveLength(1)
  })

  it('re-arms the deferred re-init after the session client is replaced', async () => {
    const worker = deferredWorker()
    const { result, rerender } = mountClients(worker)
    await flush()
    act(() => {
      result.current.reapplyLastChoice(SESSION)
    })
    await flush()

    act(() => {
      result.current.disposeClient(SESSION)
    })
    await flush()
    rerender()
    await flush()
    expect(worker.sessionInits(), 'a fresh client starts the session again').toHaveLength(2)

    act(() => {
      result.current.reapplyLastChoice(SESSION)
    })
    await flush()
    await act(async () => {
      worker.ready(SESSION)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(worker.sessionInits()).toHaveLength(3)
    expect(worker.sessionInits()[2]).toMatchObject({ forceReinit: true, startFromLastChoice: true })
  })
})
