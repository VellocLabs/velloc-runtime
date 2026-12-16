// @vitest-environment happy-dom
/** A message sent while a folder choice is still being applied waits for it (F-9). */
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import type { BrowserWorkerClientTransport } from '../browser/webview/BrowserRuntimeClient'
import { notePlaceChange, placeSettled } from '../browser/webview/pendingSessionPlace'
import { useMultiSessionClients } from '../browser/webview/useMultiSessionClients'
import type { AgentWorkerInboundMessage } from '../browser/worker/workerProtocol'

const tick = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

it('holds a message of that session only, until the change has settled', async () => {
  const sent: string[] = []
  const createWorkerTransport = (): BrowserWorkerClientTransport => {
    const listeners = new Set<(message: unknown) => void>()
    let sessionId = ''
    return {
      async postMessage(message: AgentWorkerInboundMessage) {
        if (message.type === 'worker.init') {
          sessionId = message.payload.sessionId ?? ''
          const payload = { initialized: true, sessionId, cwd: '/w', messageCount: 0, isBusy: false, toolNames: [], commandNames: [], availableModels: [], pendingBridgeRequestIds: [] }
          for (const listener of listeners) listener({ type: 'worker.ready', payload })
        } else if (message.type === 'worker.submitMessage') sent.push(sessionId)
      },
      addMessageListener(listener) {
        listeners.add(listener as (message: unknown) => void)
        return () => listeners.delete(listener as (message: unknown) => void)
      },
    }
  }
  const { result } = renderHook(() =>
    useMultiSessionClients({
      activeSessionId: 'a',
      mountedSessionIds: ['a', 'b'],
      createWorkerTransport,
      hostBridgeTransport: {
        async request(request) {
          return { id: request.id, route: request.route, ok: true, result: {} as never }
        },
      },
      createInitPayload: sessionId => ({ cwd: '/w', sessionId }),
    }),
  )
  await tick()
  let apply = () => {}
  notePlaceChange('a', new Promise<void>(resolve => (apply = resolve)))
  void result.current.sessionActionsFor('a').submitPrompt('hello')
  void result.current.submitPromptToSession('b', 'hello')
  // 'a' was asked to send first, so without the hold it would be here before 'b'.
  await vi.waitFor(() => expect(sent).toEqual(['b']))
  await tick()
  expect(sent).toEqual(['b'])
  apply()
  await vi.waitFor(() => expect(sent).toEqual(['b', 'a']))
})

it('waits for a change made while it waits', async () => {
  let first = () => {}
  let second = () => {}
  let done = false
  notePlaceChange('s', new Promise<void>(resolve => (first = resolve)))
  void Promise.resolve(placeSettled('s')).then(() => (done = true))
  notePlaceChange('s', new Promise<void>(resolve => (second = resolve)))
  first()
  await tick()
  expect(done).toBe(false)
  second()
  await tick()
  expect(done).toBe(true)
  expect(placeSettled('s')).toBeNull()
})
