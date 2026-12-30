/**
 * A window page stays while a turn runs over its host port (P-2): the desktop shell destroys a closed
 * window's page once nothing holds it, and the port, with every call on it, goes with the page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdPageForRuntime } from '../browser/boot/runtimePageHold'
import { BridgeRequestRouter } from '../browser/worker/BridgeRequestRouter'
import { PortMessageRouter } from '../browser/worker/PortMessageRouter'

const channels: MessageChannel[] = []

function hostPort(): MessagePort {
  const channel = new MessageChannel()
  channels.push(channel)
  return channel.port1
}

function setup() {
  let busy = false
  let halted = false
  const router = new BridgeRequestRouter({
    getSessionWorker: () => undefined,
    listSessionIds: () => [].values(),
    hasLiveTurn: () => busy || halted,
    hasRunningTurn: () => busy,
    onDirectTransportChanged: () => {},
  })
  const setBusy = (value: boolean) => {
    busy = value
    router.onSessionStatusChanged()
  }
  const haltOnPerson = () => {
    halted = true
    setBusy(false)
  }
  const removeBusySession = () => {
    busy = false
  }
  return { router, setBusy, haltOnPerson, removeBusySession }
}

afterEach(() => {
  vi.useRealTimers()
  for (const channel of channels.splice(0)) {
    channel.port1.close()
    channel.port2.close()
  }
})

describe("the window page behind the runtime's host port", () => {
  it('is held from the start of a turn to its end, with no host call needed', () => {
    const { router, setBusy } = setup()
    const holdPage = vi.fn()
    router.setHostPort(hostPort(), { holdPage })
    expect(holdPage).not.toHaveBeenCalled()

    setBusy(true)
    setBusy(true)
    expect(holdPage.mock.calls).toEqual([[true]])
    setBusy(false)
    expect(holdPage.mock.calls).toEqual([[true], [false]])
  })

  it("stays held while the runtime host page's port waits for the turn, and is let go when it takes over", () => {
    const { router, setBusy } = setup()
    const holdPage = vi.fn()
    router.setHostPort(hostPort(), { holdPage })
    setBusy(true)
    router.setHostPort(hostPort(), { fromRuntimeHost: true })
    expect(holdPage.mock.calls).toEqual([[true]])

    setBusy(false)
    expect(holdPage.mock.calls).toEqual([[true], [false]])
    setBusy(true)
    expect(holdPage).toHaveBeenCalledTimes(2)
  })

  it("is let go when the turn stops to wait on the person, with the other port still waiting", () => {
    const { router, setBusy, haltOnPerson } = setup()
    const holdPage = vi.fn()
    router.setHostPort(hostPort(), { holdPage })
    setBusy(true)
    router.setHostPort(hostPort(), { fromRuntimeHost: true })
    const live = router.getDirectTransport()
    haltOnPerson()
    expect(router.getDirectTransport()).toBe(live)
    expect(holdPage.mock.calls).toEqual([[true], [false]])
  })

  it('is let go when the busy session is removed, which reports no status', () => {
    vi.useFakeTimers()
    const { router, setBusy, removeBusySession } = setup()
    const holdPage = vi.fn()
    router.setHostPort(hostPort(), { holdPage })
    setBusy(true)
    vi.advanceTimersByTime(10_000)
    expect(holdPage.mock.calls).toEqual([[true]])

    removeBusySession()
    vi.advanceTimersByTime(2000)
    expect(holdPage.mock.calls).toEqual([[true], [false]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not held on standby, and is once its port takes over mid-turn', () => {
    const { router, setBusy } = setup()
    const holdPage = vi.fn()
    const runtimeHost = hostPort()
    router.setHostPort(runtimeHost, { fromRuntimeHost: true })
    router.setHostPort(hostPort(), { holdPage })
    setBusy(true)
    expect(holdPage).not.toHaveBeenCalled()

    runtimeHost.dispatchEvent(new Event('close'))
    expect(holdPage.mock.calls).toEqual([[true]])
  })
})

describe('the hold on the wire', () => {
  it("goes to the page that sent the port, never to the runtime host page", () => {
    const setHostBridgePort = vi.fn()
    const router = new PortMessageRouter({ setHostBridgePort, runtimeHostSaid: vi.fn() } as never)
    const page = { postMessage: vi.fn() }
    const deliver = (data: Record<string, unknown>) =>
      router.handle(page as unknown as MessagePort, { data, ports: [hostPort()] } as unknown as MessageEvent)

    deliver({ type: 'bridge.setPort', owner: 'runtime-host' })
    expect(setHostBridgePort.mock.calls[0]?.[2]).toBeUndefined()
    deliver({ type: 'bridge.setPort' })
    const holdPage = setHostBridgePort.mock.calls[1]?.[2] as (held: boolean) => void
    holdPage(true)
    expect(page.postMessage).toHaveBeenCalledWith({ type: 'port.holdPage', held: true })
  })

  it('takes one hold on the page and releases it', () => {
    const target = new EventTarget()
    const release = vi.fn()
    const hold = vi.fn(() => release)
    holdPageForRuntime(target as unknown as MessagePort, hold)
    const say = (data: unknown) => target.dispatchEvent(new MessageEvent('message', { data }))

    say(null)
    say({ type: 'runtime.alive' })
    expect(hold).not.toHaveBeenCalled()
    say({ type: 'port.holdPage', held: true })
    say({ type: 'port.holdPage', held: true })
    expect(hold).toHaveBeenCalledTimes(1)
    say({ type: 'port.holdPage', held: false })
    say({ type: 'port.holdPage', held: false })
    expect(release).toHaveBeenCalledTimes(1)
    say({ type: 'port.holdPage', held: true })
    expect(hold).toHaveBeenCalledTimes(2)
  })
})
