/**
 * A change of the providers reaches the sessions no page has mounted: an empty
 * one that a launcher hands back must offer the models added meanwhile.
 */
import { describe, expect, it, vi } from 'vitest'
import { SessionInitOrchestrator, type SessionInitEntry, type SessionInitOrchestratorHost } from '../browser/worker/SessionInitOrchestrator'
import { SharedWorkerSessionManager } from '../browser/worker/SharedWorkerSessionManager'

const REFRESH = { type: 'worker.refreshModelCatalog' }
const port = () => ({ postMessage: vi.fn() }) as unknown as MessagePort

function entry(ports: MessagePort[] = [], initialized = true) {
  const receiveFrame = vi.fn(async () => {})
  const worker = { receiveFrame, getSnapshot: () => ({ initialized, messageCount: 0 }) }
  return { receiveFrame, entry: { ports: new Set(ports), worker } as unknown as SessionInitEntry }
}

describe('providers.changed in the runtime', () => {
  function rig() {
    const manager = new SharedWorkerSessionManager({
      createWorker: () => {
        throw new Error('no session is created here')
      },
    } as never)
    const unwatched = entry()
    const mounted = entry([port()])
    manager.sessions.set('unwatched', unwatched.entry as never)
    manager.sessions.set('mounted', mounted.entry as never)
    const publish = (capability: string, payload: Record<string, unknown>) =>
      manager.runtimeHub.publishLegacyBroadcast({ namespace: 'nexus', capability, action: 'changed' } as never, payload)
    return { unwatched, mounted, publish }
  }

  it('has every session without a client read the catalog again; a page asks for those it shows', () => {
    const { unwatched, mounted, publish } = rig()
    publish('providers', { configs: {} })
    publish('providers', { configs: {}, reason: 'listing', listedProviderIds: ['shared.1'] })
    expect(unwatched.receiveFrame.mock.calls).toEqual([[REFRESH], [REFRESH]])
    expect(mounted.receiveFrame).not.toHaveBeenCalled()
  })

  it('asks for nothing when only the order changed, or something else did', () => {
    const { unwatched, publish } = rig()
    publish('providers', { configs: {}, reason: 'order' })
    publish('agent', {})
    expect(unwatched.receiveFrame).not.toHaveBeenCalled()
  })
})

describe('a page that opens a session the runtime holds', () => {
  async function open(initialized: boolean) {
    const held = entry([], initialized)
    const host = {
      getEntry: () => held.entry,
      ensureStorage: async () => {},
      isSessionMarkedShutdown: async () => false,
      announceSessionStatus: () => {},
      trace: () => {},
    } as unknown as SessionInitOrchestratorHost
    const page = port()
    await new SessionInitOrchestrator(host).handle(page, { type: 'worker.init', sessionId: 's', payload: {} } as never)
    return { ...held, page }
  }

  it('gets it at once, and the session reads the catalog again', async () => {
    const { page, receiveFrame, entry: held } = await open(true)
    expect(page.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'worker.ready', sessionId: 's' }))
    expect(held.ports.has(page)).toBe(true)
    expect(receiveFrame.mock.calls).toEqual([[REFRESH]])
  })

  it('leaves one that is still being built alone: its own start reads the catalog', async () => {
    expect((await open(false)).receiveFrame).not.toHaveBeenCalled()
  })
})
