import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  holdFirstHostInit,
  isHostInitMessage,
  resetHostInitInboxForTests,
  takeHeldHostInit,
} from '../browser/boot/hostInitInbox'
import { runRuntimeHostPage } from '../browser/boot/runtimeHostPage'

// The host's first handshake ping can arrive before the boot code listens; the
// inbox keeps it so the page answers it instead of waiting for the next ping.

function windowLike() {
  const listeners = new Set<(event: MessageEvent) => void>()
  const target = {
    addEventListener: (_type: string, listener: unknown) => {
      listeners.add(listener as (event: MessageEvent) => void)
    },
    removeEventListener: (_type: string, listener: unknown) => {
      listeners.delete(listener as (event: MessageEvent) => void)
    },
  } as unknown as Pick<typeof globalThis, 'addEventListener' | 'removeEventListener'>
  const deliver = (event: Partial<MessageEvent>) => {
    for (const listener of [...listeners]) listener(event as MessageEvent)
  }
  return { target, listeners, deliver }
}

const trusted = (origin: string) => origin === 'chrome://shell'
const shell = () => ({ postMessage: vi.fn() })
const init = (source: unknown, origin = 'chrome://shell') => ({
  data: { type: 'nexus-init', nexus: true, panelId: 'main' },
  source: source as never,
  origin,
})

describe('host init inbox', () => {
  afterEach(() => resetHostInitInboxForTests())

  it('keeps the first ping, answers nothing, and hands it over once', () => {
    const page = windowLike()
    const host = shell()
    holdFirstHostInit(page.target, trusted)
    page.deliver(init(host))
    expect(host.postMessage).not.toHaveBeenCalled()
    expect(page.listeners.size).toBe(0)
    const held = takeHeldHostInit()
    expect(held?.origin).toBe('chrome://shell')
    expect(held?.source).toBe(host)
    expect((held?.data as { panelId?: string }).panelId).toBe('main')
    expect(takeHeldHostInit()).toBeNull()
  })

  it('keeps nothing from an untrusted origin or another message', () => {
    const page = windowLike()
    holdFirstHostInit(page.target, trusted)
    page.deliver(init(shell(), 'https://elsewhere.example'))
    page.deliver({ data: { type: 'nexus-theme' }, source: shell() as never, origin: 'chrome://shell' })
    page.deliver({ data: { type: 'nexus-init', nexus: true }, source: null, origin: 'chrome://shell' })
    expect(page.listeners.size).toBe(1)
    expect(takeHeldHostInit()).toBeNull()
  })

  it('stops listening when taken empty, and a second hold adds no listener', () => {
    const page = windowLike()
    holdFirstHostInit(page.target, trusted)
    holdFirstHostInit(page.target, trusted)
    expect(page.listeners.size).toBe(1)
    expect(takeHeldHostInit()).toBeNull()
    expect(page.listeners.size).toBe(0)
    page.deliver(init(shell()))
    expect(takeHeldHostInit()).toBeNull()
  })

  it('reads a host ping by type, mark, source and origin', () => {
    expect(isHostInitMessage(init(shell()), trusted)).toBe(true)
    expect(isHostInitMessage(init(shell(), 'https://elsewhere.example'), trusted)).toBe(false)
    expect(isHostInitMessage({ data: null, source: shell() as never, origin: 'chrome://shell' }, trusted)).toBe(false)
  })
})

describe('the runtime host page and an early ping', () => {
  afterEach(() => resetHostInitInboxForTests())

  function start(takeEarlyInit?: () => ReturnType<typeof takeHeldHostInit>) {
    const page = windowLike()
    const posted: { message: { type: string }; transfer: Transferable[] }[] = []
    const done = runRuntimeHostPage({
      workerPort: { postMessage: (message, transfer) => posted.push({ message, transfer }) },
      installKernelHost: vi.fn(),
      target: page.target,
      holdLock: () => true,
      isTrustedOrigin: trusted,
      ...(takeEarlyInit ? { takeEarlyInit } : {}),
    })
    return { page, posted, done }
  }

  it('answers a ping that came before it listened, then takes the ports from that shell', async () => {
    const host = shell()
    const h = start(() => init(host))
    expect(host.postMessage).toHaveBeenCalledTimes(1)
    expect(host.postMessage).toHaveBeenCalledWith({ type: 'nexus-init-ack' }, 'chrome://shell')
    const pagePorts = new MessageChannel()
    const workerPorts = new MessageChannel()
    h.page.deliver({
      data: { type: 'nexus-bridge-bootstrap', nexus: true },
      source: host as never,
      origin: 'chrome://shell',
      ports: [pagePorts.port1, workerPorts.port1],
    })
    await h.done
    expect(h.posted[1].message).toEqual({ type: 'bridge.setPort', owner: 'runtime-host' })
    for (const port of [pagePorts.port1, pagePorts.port2, workerPorts.port1, workerPorts.port2]) port.close()
  })

  it('takes the ping the inbox held', () => {
    const entry = windowLike()
    const host = shell()
    holdFirstHostInit(entry.target)
    entry.deliver(init(host, 'chrome://custom.top-chrome'))
    const posted: unknown[] = []
    void runRuntimeHostPage({
      workerPort: { postMessage: message => posted.push(message) },
      installKernelHost: vi.fn(),
      target: windowLike().target,
      holdLock: () => true,
    })
    expect(host.postMessage).toHaveBeenCalledWith({ type: 'nexus-init-ack' }, 'chrome://custom.top-chrome')
  })

  it('does not answer an early ping from an origin it does not trust', () => {
    const host = shell()
    start(() => init(host, 'https://elsewhere.example'))
    expect(host.postMessage).not.toHaveBeenCalled()
  })

  it('waits for a live ping when none came early', () => {
    const host = shell()
    const h = start(() => null)
    expect(host.postMessage).not.toHaveBeenCalled()
    h.page.deliver(init(host))
    expect(host.postMessage).toHaveBeenCalledTimes(1)
  })
})
