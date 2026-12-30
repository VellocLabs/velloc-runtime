// @vitest-environment happy-dom
/** Binding a session's folder, and writing to a session opened in the same tick (F-17). */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { BrowserWorkerClientTransport } from '../browser/webview/BrowserRuntimeClient'
import { useMultiSessionClients } from '../browser/webview/useMultiSessionClients'
import type { AgentWorkerInboundMessage } from '../browser/worker/workerProtocol'

const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

/** A runtime that takes only `/work/…` folders and answers an open when `open()` is called. */
function mount() {
  const posted: AgentWorkerInboundMessage[] = []
  const waiting: Array<() => void> = []
  let held = false
  const createWorkerTransport = (): BrowserWorkerClientTransport => {
    const listeners = new Set<(message: unknown) => void>()
    const emit = (message: unknown) => { for (const listener of listeners) listener(message) }
    return {
      // Returns nothing, as the app's own transports do.
      postMessage(message: AgentWorkerInboundMessage) {
        posted.push(message)
        if (message.type !== 'worker.init') return
        const { sessionId, projectRoot } = message.payload
        if (projectRoot === '/refused') {
          emit({ type: 'worker.error', payload: { message: 'cannot open' } })
          return
        }
        const ready = () => emit({
          type: 'worker.ready',
          payload: {
            initialized: true, sessionId, cwd: '/workspace', modelCatalog: null, availableModels: [],
            toolNames: [], commandNames: [], messageCount: 0, isBusy: false, isStopping: false,
            pendingBridgeRequestIds: [], needsProjectFolder: !projectRoot?.startsWith('/work/'),
          },
        })
        if (held) waiting.push(ready)
        else ready()
      },
      addMessageListener(listener) {
        listeners.add(listener as (message: unknown) => void)
        return () => listeners.delete(listener as (message: unknown) => void)
      },
    }
  }
  const { result, rerender } = renderHook(({ mounted }) =>
    useMultiSessionClients({
      activeSessionId: mounted.at(-1)!,
      mountedSessionIds: mounted,
      createWorkerTransport,
      hostBridgeTransport: {
        async request(request) {
          return { id: request.id, route: request.route, ok: true, result: {} as never }
        },
      },
      createInitPayload: sessionId => ({ cwd: '/workspace', sessionId }),
    }),
  { initialProps: { mounted: ['s1'] } })
  return { result, show: (...mounted: string[]) => rerender({ mounted }), posted, hold: () => { held = true }, open: () => waiting.splice(0).forEach(ready => ready()) }
}

describe('useMultiSessionClients', () => {
  it('says whether the runtime took the folder', async () => {
    const { result } = mount()
    await tick()
    let bound: boolean | undefined
    await act(async () => { bound = await result.current.rebindProjectFolder('s1', 'D:\\') })
    expect(bound).toBe(false)
    await act(async () => { bound = await result.current.rebindProjectFolder('s1', '/work/api') })
    expect(bound).toBe(true)
  })

  it('answers when the runtime refuses to re-open the session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { result } = mount()
    await tick()
    let bound: boolean | undefined
    await act(async () => { bound = await result.current.rebindProjectFolder('s1', '/refused') })
    expect(bound).toBe(false)
  })

  it('holds a write to a session opened in the same tick until that session is up', async () => {
    const { result, show, posted, hold, open } = mount()
    await tick()
    hold()
    const writes = () => posted.filter(message => message.type === 'worker.updateSessionMetadata')
    let write!: Promise<void>
    act(() => { write = result.current.updateSessionMetadata('chat', { composerDraft: 'hi' }, { start: true }) })
    show('s1', 'chat')
    await tick()
    expect(writes()).toEqual([])
    await act(async () => {
      open()
      await write
    })
    expect(writes()).toEqual([
      { type: 'worker.updateSessionMetadata', payload: { metadata: { composerDraft: 'hi' } } },
    ])
  })
})
