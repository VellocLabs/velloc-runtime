// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
import { createElement, useEffect } from 'react'
import { describe, expect, it } from 'vitest'

import type { BrowserWorkerClientTransport } from '../browser/webview/BrowserRuntimeClient'
import { useMultiSessionClients } from '../browser/webview/useMultiSessionClients'
import type {
  AgentRuntimeWorkerSnapshot,
  AgentWorkerInboundMessage,
} from '../browser/worker/workerProtocol'

/**
 * The Diff view asks for the turn history when it shows (F-9, "Computed on
 * need"). A view restored with the session mounts before the session's
 * client exists; its ask must still reach the session's worker.
 */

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

function workerFactory() {
  const posted: Array<{ sessionId: string; message: AgentWorkerInboundMessage }> = []
  const createWorkerTransport = (): BrowserWorkerClientTransport => {
    const listeners = new Set<(message: unknown) => void>()
    let sessionId = ''
    return {
      async postMessage(message: AgentWorkerInboundMessage) {
        if (message.type === 'worker.init') {
          sessionId = message.payload.sessionId ?? ''
          for (const listener of listeners) {
            listener({ type: 'worker.ready', payload: snapshot(sessionId) })
          }
          return
        }
        posted.push({ sessionId, message })
      },
      addMessageListener(listener) {
        listeners.add(listener as (message: unknown) => void)
        return () => listeners.delete(listener as (message: unknown) => void)
      },
    }
  }
  return { createWorkerTransport, posted }
}

function AsksOnMount({ ask }: { ask: () => void }) {
  useEffect(() => {
    ask()
  }, [ask])
  return null
}

describe('useMultiSessionClients - requestTurnDiffHistory', () => {
  it('reaches the worker when a child view asks before the client exists', async () => {
    const workers = workerFactory()
    function Shell() {
      const clients = useMultiSessionClients({
        activeSessionId: 'session-a',
        mountedSessionIds: ['session-a'],
        createWorkerTransport: workers.createWorkerTransport,
        hostBridgeTransport: {
          async request(request) {
            return { id: request.id, route: request.route, ok: true, result: {} as never }
          },
        },
        createInitPayload: sessionId => ({ cwd: '/workspace', sessionId }),
      })
      return createElement(AsksOnMount, { ask: clients.requestTurnDiffHistory })
    }

    render(createElement(Shell))
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })

    const asks = workers.posted.filter(
      entry => entry.message.type === 'worker.getTurnDiffHistory',
    )
    expect(asks).toHaveLength(1)
    expect(asks[0]!.sessionId).toBe('session-a')
  })
})
