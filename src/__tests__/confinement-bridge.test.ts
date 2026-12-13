import { describe, it, expect } from 'vitest'
import { BrowserHostBridge } from '../browser/bridge/BrowserHostBridge'
import type {
  BrowserBridgeTransport,
  BrowserHostManifest,
} from '../browser/bridge/browserBridgeProtocol'
import { NEXUS_DIRECT_BRIDGE_CAPABILITIES } from '../browser/bridge/directBridgeCapabilities'

function manifestWith(capabilities: string[]): BrowserHostManifest {
  return {
    capabilities,
    toolNames: [],
    commandNames: [],
    hostedTools: [],
  } as BrowserHostManifest
}

function bridgeWith(transport: BrowserBridgeTransport): BrowserHostBridge {
  return new BrowserHostBridge({
    transport,
    hostManifest: manifestWith(['confinement']),
  })
}

type BridgeEvent = {
  route: { capability: string; action: string }
  payload: unknown
}
type EventHandler = (event: BridgeEvent) => void

type FakeTransport = {
  transport: BrowserBridgeTransport
  events: EventHandler[]
  requests: Array<{
    id: string
    route: { capability: string; action: string }
    payload: unknown
  }>
  /** Settles the pending request; the call answers with the fake result. */
  release: () => Promise<void>
}

// A request stays pending until `release()`, so a test can push events while
// the call is in flight (the subscription lives until the reply).
function fakeTransport(result: unknown): FakeTransport {
  const events: EventHandler[] = []
  const requests: FakeTransport['requests'] = []
  let release: () => void = () => {}
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = {
    request: async (req: FakeTransport['requests'][number]) => {
      requests.push(req)
      await pending
      return { ok: true, result }
    },
    subscribeEvents: (handler: EventHandler) => {
      events.push(handler)
      return () => {
        const index = events.indexOf(handler)
        if (index >= 0) events.splice(index, 1)
      }
    },
  } as unknown as BrowserBridgeTransport
  return {
    transport,
    events,
    requests,
    release: async () => {
      release()
      await pending
    },
  }
}

const PREPARE_OK = {
  ready: true,
  reason: '',
  systemError: 0,
  changed: true,
  objectsDone: 2,
  objectsFailed: 0,
  failedObjects: [],
}

describe('confinement bridge capability', () => {
  it('is part of the direct bridge surface', () => {
    expect(NEXUS_DIRECT_BRIDGE_CAPABILITIES.has('confinement')).toBe(true)
  })

  it('asks the host for the backend description', async () => {
    const backend = { id: 'test', available: true, levels: ['workspace-write'] }
    const { transport, requests, release } = fakeTransport(backend)
    const call = bridgeWith(transport).confinement.backend()
    await release()
    await expect(call).resolves.toEqual(backend)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.route).toMatchObject({
      capability: 'confinement',
      action: 'backend',
    })
    expect(requests[0]!.payload).toEqual({})
  })

  it('reads readiness for one root', async () => {
    const { transport, requests, release } = fakeTransport({ prepared: true })
    const call = bridgeWith(transport).confinement.readiness('C:\\work')
    await release()
    await expect(call).resolves.toEqual({ prepared: true })
    expect(requests[0]!.route.action).toBe('readiness')
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work' })
  })

  it('sends a readiness shape only when one is asked for', async () => {
    const answer = {
      prepared: false,
      reason: 'workspace-shape-mismatch',
      preparedShapes: ['relaxed', 'strict'],
      options: [],
    }
    const { transport, requests, release } = fakeTransport(answer)
    const call = bridgeWith(transport).confinement.readiness('C:\\work', {
      shape: 'fence',
    })
    await release()
    await expect(call).resolves.toEqual(answer)
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work', shape: 'fence' })
  })

  it('sends the prepare shape and options beside the root', async () => {
    const { transport, requests, release } = fakeTransport({
      ...PREPARE_OK,
      shape: 'fence',
    })
    const call = bridgeWith(transport).confinement.prepare('C:\\work', {
      shape: 'fence',
      options: ['deny-local-low'],
      onProgress: () => {},
    })
    await release()
    await expect(call).resolves.toEqual({ ...PREPARE_OK, shape: 'fence' })
    expect(requests[0]!.payload).toEqual({
      root: 'C:\\work',
      shape: 'fence',
      options: ['deny-local-low'],
    })
  })

  it('leaves the shape off a revoke', async () => {
    const { transport, requests, release } = fakeTransport(PREPARE_OK)
    const call = bridgeWith(transport).confinement.revoke('C:\\work')
    await release()
    await call
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work' })
  })

  it('prepares a root and forwards only this call progress', async () => {
    const { transport, events, requests, release } = fakeTransport(PREPARE_OK)
    const progress: Array<{ done: number; failed: number }> = []
    const promise = bridgeWith(transport).confinement.prepare('C:\\work', {
      onProgress: (p) => progress.push({ done: p.done, failed: p.failed }),
    })
    expect(events).toHaveLength(1)
    const requestId = requests[0]!.id
    events[0]!({
      route: { capability: 'confinement', action: 'onWorkspaceProgress' },
      payload: { request_id: requestId, done: 3, failed: 1 },
    })
    events[0]!({
      route: { capability: 'confinement', action: 'onWorkspaceProgress' },
      payload: { request_id: 'other', done: 9, failed: 9 },
    })
    events[0]!({
      route: { capability: 'confinement', action: 'prepare' },
      payload: { request_id: requestId, done: 9, failed: 9 },
    })
    await release()
    await expect(promise).resolves.toEqual(PREPARE_OK)
    expect(progress).toEqual([{ done: 3, failed: 1 }])
    expect(requests[0]!.route.action).toBe('prepare')
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work' })
    expect(events).toHaveLength(0)
  })

  it('revokes with the same progress contract', async () => {
    const { transport, requests, release } = fakeTransport({ ...PREPARE_OK, ready: false })
    const call = bridgeWith(transport).confinement.revoke('C:\\work')
    await release()
    await expect(call).resolves.toEqual({ ...PREPARE_OK, ready: false })
    expect(requests[0]!.route.action).toBe('revoke')
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work' })
  })

  it('cancels a running prepare', async () => {
    const { transport, requests, release } = fakeTransport({ ok: true })
    const call = bridgeWith(transport).confinement.cancelPrepare('C:\\work')
    await release()
    await expect(call).resolves.toEqual({ ok: true })
    expect(requests[0]!.route.action).toBe('cancelPrepare')
    expect(requests[0]!.payload).toEqual({ root: 'C:\\work' })
  })

  it('rejects a host that does not serve the capability', async () => {
    const { transport } = fakeTransport({})
    const bridge = new BrowserHostBridge({
      transport,
      hostManifest: manifestWith([]),
    })
    await expect(bridge.confinement.backend()).rejects.toThrow(/NOT_IMPLEMENTED/)
  })

  it('unsubscribes when a prepare fails', async () => {
    const events: EventHandler[] = []
    const transport = {
      request: async () => ({
        ok: false,
        error: { code: 'WORKSPACE_NOT_PREPARED', message: 'no' },
      }),
      subscribeEvents: (handler: EventHandler) => {
        events.push(handler)
        return () => {
          const index = events.indexOf(handler)
          if (index >= 0) events.splice(index, 1)
        }
      },
    } as unknown as BrowserBridgeTransport
    await expect(
      bridgeWith(transport).confinement.prepare('C:\\work', {
        onProgress: () => {},
      }),
    ).rejects.toThrow(/WORKSPACE_NOT_PREPARED/)
    expect(events).toHaveLength(0)
  })
})
