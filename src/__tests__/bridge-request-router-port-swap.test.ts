/**
 * A host port replaced while calls are pending on it (P-3): the calls keep their replies, new calls
 * go to the new port, and the old port is closed once drained.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeRequestRouter } from '../browser/worker/BridgeRequestRouter'
import { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import type { AgentWorkerInboundMessage } from '../browser/worker/workerProtocol'
import type { BrowserBridgeResponse } from '../browser/bridge/browserBridgeProtocol'

type HostRequest = { id: string; route: { capability: string; action: string } }

const channels: MessageChannel[] = []

function hostSide() {
  const channel = new MessageChannel()
  channels.push(channel)
  const requests: HostRequest[] = []
  channel.port2.onmessage = event => {
    requests.push(JSON.parse(event.data as string))
  }
  const answer = (request: HostRequest, result: unknown) => {
    channel.port2.postMessage(JSON.stringify({
      hostBridge: true,
      direction: 'response',
      id: request.id,
      route: request.route,
      ok: true,
      result,
    }))
  }
  const event = (capability: string, action: string, payload: unknown) => {
    channel.port2.postMessage(JSON.stringify({
      hostBridge: true,
      direction: 'event',
      route: { namespace: 'nexus', capability, action },
      payload,
    }))
  }
  return { port: channel.port1, requests, answer, event }
}

function setup() {
  const inbox: AgentWorkerInboundMessage[] = []
  const router = new BridgeRequestRouter({
    getSessionWorker: sessionId =>
      sessionId === 's1'
        ? { receiveFrame: async (message: AgentWorkerInboundMessage) => { inbox.push(message) } }
        : undefined,
    listSessionIds: () => ['s1'].values(),
    onDirectTransportChanged: () => {},
  })
  const responses = () =>
    inbox
      .filter(m => m.type === 'worker.bridgeResponse')
      .map(m => (m as { payload: BrowserBridgeResponse }).payload)
  const events = () =>
    inbox
      .filter(m => m.type === 'worker.bridgeEvent')
      .map(m => (m as { payload: { route: { action: string } } }).payload.route.action)
  return { router, responses, events }
}

const spawn = (id: string) => ({
  id,
  route: { namespace: 'nexus', capability: 'shell', action: 'spawnBackground' },
  payload: { command: 'sleep 8' },
})

afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close()
    channel.port2.close()
  }
})

describe('what a session may ask of the host', () => {
  it("a session's request for this computer's key is refused and never reaches the host", async () => {
    const { router, responses } = setup()
    const host = hostSide()
    router.setHostPort(host.port)
    for (const action of ['get', 'list', 'create', 'use', 'rename', 'remove', 'sign']) {
      router.routeRequest('s1', { id: `key-${action}`, route: { namespace: 'nexus', capability: 'deviceKey', action }, payload: {} })
    }
    router.routeRequest('s1', spawn('spawn-1'))

    await expect.poll(() => host.requests.length).toBe(1)
    expect(host.requests[0].id).toBe('spawn-1')
    await expect.poll(() => responses().length).toBe(7)
    for (const response of responses()) {
      expect(response).toMatchObject({ ok: false, error: { code: 'bridge_transport_error' } })
    }
  })

  it("nor for the account's secrets, its sign-in code or what is handed out for sharing, while its own go on", async () => {
    const { router, responses } = setup()
    const host = hostSide()
    router.setHostPort(host.port)
    let count = 0
    const ask = (capability: string, action: string, payload: unknown) =>
      router.routeRequest('s1', { id: `${count += 1}`, route: { namespace: 'nexus', capability, action }, payload })
    const refused: Array<[string, string, unknown]> = [
      ...['set', 'has', 'delete'].map((action): [string, string, unknown] => ['secrets', action, { name: 'account:refresh', value: 'x' }]),
      ['secrets', 'listNames', { namespace: 'account' }],
      ['network', 'httpRequest', { url: 'https://account.velloc.app/v1/account', accountSecrets: true }],
      ['network', 'streamOpen', { url: 'https://account.velloc.app/v1/account', accountSecrets: true }],
      ['appInfo', 'takeAccountLink', {}], ['appInfo', 'takeShareInvite', {}], ['appInfo', 'getDeviceCode', { audience: 'a' }],
      ['appInfo', 'setSharedModelUsers', { remainingMs: [1] }], ['appInfo', 'setServingSharedModels', { serving: true }],
    ]
    for (const [capability, action, payload] of refused) ask(capability, action, payload)
    await expect.poll(() => responses().length).toBe(refused.length)
    expect(responses().every(({ ok }) => !ok)).toBe(true)

    ask('secrets', 'has', { name: 'mcp:account:refresh' })
    ask('secrets', 'listNames', { namespace: 'mcp' })
    ask('secrets', 'listNames', undefined)
    ask('network', 'httpRequest', { url: 'https://example.com' })
    ask('appInfo', 'getVersionInfo', {})
    await expect.poll(() => host.requests.length).toBe(5)
    expect(host.requests.map(({ id }) => Number(id) - refused.length)).toEqual([1, 2, 3, 4, 5])
  })
})

describe('host port replaced while a call is pending', () => {
  it("a call pending on the window's port gets its reply after the runtime host page's port replaces it", async () => {
    const { router, responses } = setup()
    const windowHost = hostSide()
    const runtimeHost = hostSide()
    router.setHostPort(windowHost.port)
    router.routeRequest('s1', spawn('spawn-1'))
    await expect.poll(() => windowHost.requests.length).toBe(1)

    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    windowHost.answer(windowHost.requests[0], { shellId: 'bg_1' })

    await expect.poll(() => responses().length).toBe(1)
    expect(responses()[0]).toMatchObject({ id: 'spawn-1', ok: true, result: { shellId: 'bg_1' } })
  })

  it('a call made after the swap goes to the new port only', async () => {
    const { router, responses } = setup()
    const windowHost = hostSide()
    const runtimeHost = hostSide()
    router.setHostPort(windowHost.port)
    router.routeRequest('s1', spawn('spawn-1'))
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    router.routeRequest('s1', spawn('spawn-2'))

    await expect.poll(() => runtimeHost.requests.length).toBe(1)
    expect(runtimeHost.requests[0].id).toBe('spawn-2')
    expect(windowHost.requests.map(r => r.id)).toEqual(['spawn-1'])
    runtimeHost.answer(runtimeHost.requests[0], { shellId: 'bg_2' })
    windowHost.answer(windowHost.requests[0], { shellId: 'bg_1' })
    await expect.poll(() => responses().length).toBe(2)
    expect(responses().every(r => r.ok)).toBe(true)
  })

  it("the pending call still receives its request-scoped events from the old port", async () => {
    const { router, events } = setup()
    const windowHost = hostSide()
    const runtimeHost = hostSide()
    router.setHostPort(windowHost.port)
    router.routeRequest('s1', spawn('spawn-1'))
    await expect.poll(() => windowHost.requests.length).toBe(1)
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })

    windowHost.event('shell', 'onStreamOutput', { streamId: 'x' })
    await expect.poll(() => events()).toEqual(['onStreamOutput'])
  })

  it('the old port is closed once its last pending call settles', async () => {
    const { router, responses } = setup()
    const windowHost = hostSide()
    const close = vi.spyOn(windowHost.port, 'close')
    router.setHostPort(windowHost.port)
    router.routeRequest('s1', spawn('spawn-1'))
    await expect.poll(() => windowHost.requests.length).toBe(1)
    router.setHostPort(hostSide().port, { fromRuntimeHost: true })
    expect(close).not.toHaveBeenCalled()

    windowHost.answer(windowHost.requests[0], {})
    await expect.poll(() => responses().length).toBe(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('an old port with nothing pending is closed at the swap', () => {
    const { router } = setup()
    const windowHost = hostSide()
    const close = vi.spyOn(windowHost.port, 'close')
    router.setHostPort(windowHost.port)
    router.setHostPort(hostSide().port, { fromRuntimeHost: true })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a call still pending when the old port closes fails with transport_disposed', async () => {
    const { router, responses } = setup()
    const windowHost = hostSide()
    router.setHostPort(windowHost.port)
    router.routeRequest('s1', spawn('spawn-1'))
    await expect.poll(() => windowHost.requests.length).toBe(1)
    router.setHostPort(hostSide().port, { fromRuntimeHost: true })

    windowHost.port.dispatchEvent(new Event('close'))
    await expect.poll(() => responses().length).toBe(1)
    expect(responses()[0]).toMatchObject({ id: 'spawn-1', ok: false, error: { code: 'transport_disposed' } })
  })

  it("the runtime host page's port closing fails its pending calls at once, even with a standby port", async () => {
    const { router, responses } = setup()
    const runtimeHost = hostSide()
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    router.setHostPort(hostSide().port)
    router.routeRequest('s1', spawn('spawn-1'))
    await expect.poll(() => runtimeHost.requests.length).toBe(1)

    runtimeHost.port.dispatchEvent(new Event('close'))
    await expect.poll(() => responses().length).toBe(1)
    expect(responses()[0]).toMatchObject({ ok: false, error: { code: 'transport_disposed' } })
  })
})

describe('DirectPortBridgeTransport.retire', () => {
  it('refuses new calls with transport_disposed', async () => {
    const host = hostSide()
    const transport = new DirectPortBridgeTransport({ port: host.port })
    const pending = transport.request(spawn('a') as never)
    transport.retire()
    const refused = await transport.request(spawn('b') as never)
    expect(refused).toMatchObject({ ok: false, error: { code: 'transport_disposed' } })
    await expect.poll(() => host.requests.length).toBe(1)
    host.answer(host.requests[0], {})
    await expect(pending).resolves.toMatchObject({ id: 'a', ok: true })
  })

  it('fails what is pending at once when its port closed before the swap', async () => {
    const host = hostSide()
    const transport = new DirectPortBridgeTransport({ port: host.port })
    const pending = transport.request(spawn('a') as never)
    host.port.dispatchEvent(new Event('close'))
    transport.retire()
    await expect(pending).resolves.toMatchObject({ id: 'a', ok: false, error: { code: 'transport_disposed' } })
  })

  it('fails a pending connection-bound opener at once and keeps the other calls', async () => {
    const host = hostSide()
    const close = vi.spyOn(host.port, 'close')
    const transport = new DirectPortBridgeTransport({ port: host.port })
    const stream = transport.request({
      id: 'stream',
      route: { namespace: 'nexus', capability: 'shell', action: 'spawn' },
      payload: { shell: 'bash', command: 'tail -f log' },
    } as never)
    const persistent = transport.request({
      id: 'persistent',
      route: { namespace: 'nexus', capability: 'shell', action: 'spawn' },
      payload: { shell: 'bash', command: 'sleep 8', persist: { logPath: 'C:/tmp/x.log' } },
    } as never)
    await expect.poll(() => host.requests.length).toBe(2)
    transport.retire()

    await expect(stream).resolves.toMatchObject({ id: 'stream', ok: false, error: { code: 'transport_disposed' } })
    expect(close).not.toHaveBeenCalled()
    host.answer(host.requests[1], { persistentId: 'p1' })
    await expect(persistent).resolves.toMatchObject({ id: 'persistent', ok: true })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('disposes itself when a pending call times out', async () => {
    vi.useFakeTimers()
    try {
      const host = hostSide()
      const close = vi.spyOn(host.port, 'close')
      const transport = new DirectPortBridgeTransport({ port: host.port, requestTimeoutMs: 1000 })
      const pending = transport.request(spawn('a') as never)
      transport.retire()
      await vi.advanceTimersByTimeAsync(1000)
      await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'bridge_timeout' } })
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
