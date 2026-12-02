/**
 * A runtime host page's port that arrives while a window's port is live and a turn runs (F-21): the
 * window's port keeps serving every host call until no session runs a turn, so the turn's host-side
 * tool session registry stays on one port.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeRequestRouter } from '../browser/worker/BridgeRequestRouter'
import type { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'

type HostRequest = { id: string; route: { capability: string; action: string } }

const channels: MessageChannel[] = []

function hostSide() {
  const channel = new MessageChannel()
  channels.push(channel)
  const requests: HostRequest[] = []
  channel.port2.onmessage = event => {
    requests.push(JSON.parse(event.data as string))
  }
  return { port: channel.port1, requests }
}

function setup() {
  let busy = true
  const changes: Array<DirectPortBridgeTransport | null> = []
  const router = new BridgeRequestRouter({
    getSessionWorker: () => ({ receiveFrame: async () => {} }),
    listSessionIds: () => ['s1'].values(),
    hasLiveTurn: () => busy,
    onDirectTransportChanged: transport => { changes.push(transport) },
  })
  return { router, changes, setBusy: (value: boolean) => { busy = value } }
}

const select = (id: string) => ({
  id,
  route: { namespace: 'nexus', capability: 'browser', action: 'select' },
  payload: { index: 12 },
})

afterEach(() => {
  vi.useRealTimers()
  for (const channel of channels.splice(0)) {
    channel.port1.close()
    channel.port2.close()
  }
})

describe("a runtime host page's port that arrives mid-turn", () => {
  it("does not take over while a turn runs: the turn's calls stay on the window's port", async () => {
    const { router, changes } = setup()
    const windowHost = hostSide()
    const runtimeHost = hostSide()
    router.setHostPort(windowHost.port)
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    router.routeRequest('s1', select('select-1'))

    await expect.poll(() => windowHost.requests.map(r => r.id)).toEqual(['select-1'])
    expect(runtimeHost.requests).toEqual([])
    expect(changes).toHaveLength(1)
  })

  it('takes over at the next idle point', async () => {
    const { router, changes, setBusy } = setup()
    const windowHost = hostSide()
    const runtimeHost = hostSide()
    router.setHostPort(windowHost.port)
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })

    router.onSessionIdle()
    expect(changes).toHaveLength(1)

    setBusy(false)
    router.onSessionIdle()
    expect(changes).toHaveLength(2)
    router.routeRequest('s1', select('select-2'))
    await expect.poll(() => runtimeHost.requests.map(r => r.id)).toEqual(['select-2'])
    expect(windowHost.requests).toEqual([])
  })

  it('takes over without a status change, once the turns are gone', () => {
    vi.useFakeTimers()
    const { router, changes, setBusy } = setup()
    router.setHostPort(hostSide().port)
    router.setHostPort(hostSide().port, { fromRuntimeHost: true })
    setBusy(false)
    vi.advanceTimersByTime(2000)
    expect(changes).toHaveLength(2)
  })

  it("takes over at once when the window's port closes", () => {
    const { router, changes } = setup()
    const windowHost = hostSide()
    router.setHostPort(windowHost.port)
    router.setHostPort(hostSide().port, { fromRuntimeHost: true })
    windowHost.port.dispatchEvent(new Event('close'))
    expect(changes).toHaveLength(2)
    expect(changes[1]).not.toBeNull()
  })

  it("a reloaded window's port lets the held port take over and goes on standby", async () => {
    const { router, changes } = setup()
    const runtimeHost = hostSide()
    const reloaded = hostSide()
    router.setHostPort(hostSide().port)
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    router.setHostPort(reloaded.port)
    expect(changes).toHaveLength(2)
    router.routeRequest('s1', select('select-3'))
    await expect.poll(() => runtimeHost.requests.map(r => r.id)).toEqual(['select-3'])
    expect(reloaded.requests).toEqual([])

    runtimeHost.port.dispatchEvent(new Event('close'))
    router.routeRequest('s1', select('select-4'))
    await expect.poll(() => reloaded.requests.map(r => r.id)).toEqual(['select-4'])
  })

  it('a newer runtime host page port adopted at once closes the held one, which never comes back', async () => {
    const { router, setBusy } = setup()
    const held = hostSide()
    const newer = hostSide()
    const close = vi.spyOn(held.port, 'close')
    router.setHostPort(hostSide().port)
    router.setHostPort(held.port, { fromRuntimeHost: true })
    setBusy(false)
    router.setHostPort(newer.port, { fromRuntimeHost: true })
    expect(close).toHaveBeenCalled()

    router.onSessionIdle()
    router.routeRequest('s1', select('select-6'))
    await expect.poll(() => newer.requests.map(r => r.id)).toEqual(['select-6'])
    expect(held.requests).toEqual([])
  })

  it('takes over at once when no turn runs', async () => {
    const { router, setBusy } = setup()
    setBusy(false)
    const runtimeHost = hostSide()
    router.setHostPort(hostSide().port)
    router.setHostPort(runtimeHost.port, { fromRuntimeHost: true })
    router.routeRequest('s1', select('select-5'))
    await expect.poll(() => runtimeHost.requests.map(r => r.id)).toEqual(['select-5'])
  })
})
