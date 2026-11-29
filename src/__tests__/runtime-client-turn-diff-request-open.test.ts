import { describe, expect, it } from 'vitest'

import {
  BrowserRuntimeClient,
  type BrowserWorkerClientTransport,
} from '../browser/webview/BrowserRuntimeClient'
import type {
  AgentRuntimeWorkerSnapshot,
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
} from '../browser/worker/workerProtocol'
import type { TurnDiffMeta } from '../utils/turnDiffs'

/**
 * The Diff view asks for the turn history as soon as it shows (F-9). On a
 * reopened session that ask can leave before the runtime has registered the
 * session, which answers only once the open is done; the history must still
 * arrive.
 */

const SESSION_ID = 'turn-diff-open-session'

const HISTORY: TurnDiffMeta[] = [
  {
    turnIndex: 2,
    promptPreview: 'write the file',
    stats: { touchedFiles: 1, plusLines: 1, minusLines: 0 },
    files: [],
  },
]

function snapshot(): AgentRuntimeWorkerSnapshot {
  return {
    initialized: true,
    sessionId: SESSION_ID,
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

/** A runtime whose open finishes when the test says so; until then it drops session frames. */
function slowOpenTransport() {
  const listeners = new Set<(message: AgentWorkerOutboundMessage) => void>()
  let registered = false
  let historyAsks = 0
  const emit = (message: AgentWorkerOutboundMessage) => {
    for (const listener of listeners) listener(message)
  }
  const transport: BrowserWorkerClientTransport = {
    async postMessage(message: AgentWorkerInboundMessage) {
      if (message.type === 'worker.getTurnDiffHistory') historyAsks += 1
      if (!registered) return
      if (message.type === 'worker.getTurnDiffHistory') {
        emit({ type: 'worker.turnDiffHistory', payload: { turns: HISTORY } })
      }
    },
    addMessageListener(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    transport,
    historyAsks: () => historyAsks,
    finishOpen: () => {
      registered = true
      emit({ type: 'worker.ready', payload: snapshot() })
    },
  }
}

function createClient(transport: BrowserWorkerClientTransport) {
  return new BrowserRuntimeClient({
    createWorkerTransport: () => transport,
    hostBridgeTransport: {
      async request(request) {
        return { id: request.id, route: request.route, ok: true, result: {} as never }
      },
    },
    initPayload: { cwd: '/workspace', sessionId: SESSION_ID },
  })
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('BrowserRuntimeClient - requestTurnDiffHistory while the session opens', () => {
  it('gets the history when asked before the runtime has opened the session', async () => {
    const runtime = slowOpenTransport()
    const client = createClient(runtime.transport)
    void client.start()
    const asked = client.requestTurnDiffHistory()
    await tick()

    runtime.finishOpen()
    await asked
    await tick()

    expect(client.getState().turnDiffHistory).toEqual(HISTORY)
  })

  it('does not ask a client disposed before the open finished', async () => {
    const runtime = slowOpenTransport()
    const client = createClient(runtime.transport)
    void client.start()
    const asked = client.requestTurnDiffHistory()
    await tick()

    await client.dispose()
    await expect(asked).resolves.toBeUndefined()
    expect(runtime.historyAsks()).toBe(0)
    expect(client.getState().turnDiffHistory).toBeNull()
  })

  it('sends one ask for repeated asks made while the session opens', async () => {
    const runtime = slowOpenTransport()
    const client = createClient(runtime.transport)
    void client.start()
    const asks = [
      client.requestTurnDiffHistory(),
      client.requestTurnDiffHistory(),
      client.requestTurnDiffHistory(),
    ]
    await tick()

    runtime.finishOpen()
    await Promise.all(asks)
    await tick()

    expect(runtime.historyAsks()).toBe(1)
    expect(client.getState().turnDiffHistory).toEqual(HISTORY)
  })
})
