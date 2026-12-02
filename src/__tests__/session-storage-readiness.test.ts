/**
 * SessionStorageCoordinator readiness: callers wait for the host port and the host's home answer however long
 * they take, and the wait is reported once; the layout follows the host's answer; a stale generation cannot
 * settle a successor's waiters; a replacement keeps the mode and waits for the next port.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  SessionStorageCoordinator,
  STORAGE_SLOW_NOTICE_MS,
} from '../browser/worker/SessionStorageCoordinator'

const TEN_MINUTES_MS = 600_000

type CoordinatorInternals = {
  establishedStorageMode: 'grouped' | 'flat' | null
  storage: unknown
  initStorage: (path: string, generation: number) => Promise<void>
}

function makeCoordinator(options: {
  getTransport: () => unknown
  onStorageReady?: () => void
}): { coordinator: SessionStorageCoordinator; internals: CoordinatorInternals } {
  const coordinator = new SessionStorageCoordinator({
    getDirectBridgeTransport: options.getTransport as never,
    onStorageReady: options.onStorageReady ?? (() => {}),
  })
  return {
    coordinator,
    internals: coordinator as unknown as CoordinatorInternals,
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('SessionStorageCoordinator — readiness waits on the host', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A host whose `fs.userHome` answers only when the test says so. */
  function heldHomeTransport() {
    const answers: Array<(value: unknown) => void> = []
    const transport = {
      request: vi.fn(() => new Promise(resolve => answers.push(resolve))),
    }
    return { transport, answers }
  }

  it('with no host port, callers wait ten minutes, the wait is reported once, and the port settles them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let transport: unknown = null
      const onStorageReady = vi.fn()
      const { coordinator, internals } = makeCoordinator({
        getTransport: () => transport,
        onStorageReady,
      })
      let settled = false
      const first = coordinator.ensureStorage('/base').then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(STORAGE_SLOW_NOTICE_MS - 1)
      expect(warn).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS)
      // A caller that joins the same wait later does not have it reported again.
      const second = coordinator.ensureStorage('/base')
      await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS)
      expect(settled).toBe(false)
      expect(internals.establishedStorageMode).toBeNull()
      expect(coordinator.getStorage()).toBeNull()
      expect(onStorageReady).not.toHaveBeenCalled()
      const notices = warn.mock.calls.filter(call => String(call[0]).includes('session storage is not ready'))
      expect(notices).toHaveLength(1)
      expect(String(notices[0]![0])).toContain('no host port yet')

      // The port arrives; this host names no home, so the layout is the flat one.
      transport = { request: async () => ({ ok: false, error: { code: 'NOT_IMPLEMENTED', message: 'no home' } }) }
      await coordinator.handleDirectTransportAttached()
      await first
      await second
      expect(settled).toBe(true)
      expect(internals.establishedStorageMode).toBe('flat')
      expect(coordinator.getStorage()).not.toBeNull()
      expect(coordinator.getGroupedStorage()).toBeNull()
      expect(coordinator.storageRoot()).toBe('/base')
      expect(onStorageReady).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('a host that names the home after ten minutes still gets the home layout', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { transport, answers } = heldHomeTransport()
      const onStorageReady = vi.fn()
      const { coordinator, internals } = makeCoordinator({
        getTransport: () => transport,
        onStorageReady,
      })
      let settled = false
      const first = coordinator.ensureStorage('/base').then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS)
      expect(settled).toBe(false)
      expect(internals.establishedStorageMode).toBeNull()
      expect(transport.request).toHaveBeenCalledTimes(1)
      const notices = warn.mock.calls.filter(call => String(call[0]).includes('session storage is not ready'))
      expect(notices).toHaveLength(1)
      expect(String(notices[0]![0])).toContain('the host has not answered')

      answers[0]!({ ok: true, result: '/home/late' })
      await first
      expect(settled).toBe(true)
      expect(internals.establishedStorageMode).toBe('grouped')
      expect(coordinator.getGroupedStorage()).not.toBeNull()
      expect(await coordinator.resolveHomeDir()).toBe('/home/late')
      expect(onStorageReady).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it("a stale attempt's completion cannot resolve or reject the successor generation's waiters", async () => {
    const transport = {}
    const { coordinator, internals } = makeCoordinator({
      getTransport: () => transport,
    })
    const attempts: Array<{
      generation: number
      resolve: () => void
      reject: (error: unknown) => void
    }> = []
    internals.initStorage = (_path, generation) =>
      new Promise<void>((resolve, reject) => {
        attempts.push({ generation, resolve, reject })
      })

    let firstSettled: 'pending' | 'resolved' | 'rejected' = 'pending'
    const first = coordinator.ensureStorage('/base').then(
      () => {
        firstSettled = 'resolved'
      },
      () => {
        firstSettled = 'rejected'
      },
    )
    await flushMicrotasks()
    expect(attempts).toHaveLength(1)

    // The transport is replaced while attempt A is in flight.
    coordinator.handleDirectTransportDetached()
    // Attempt A dies with the old transport — its rejection must NOT
    // reach the surviving waiter (generation mismatch).
    attempts[0].reject(new Error('stale transport died'))
    await flushMicrotasks()
    expect(firstSettled).toBe('pending')

    // The replacement attach starts attempt B on a newer generation; its
    // success installs storage and resolves EVERY parked waiter.
    const attach = coordinator.handleDirectTransportAttached()
    await flushMicrotasks()
    expect(attempts).toHaveLength(2)
    expect(attempts[1].generation).toBeGreaterThan(attempts[0].generation)
    internals.storage = {}
    attempts[1].resolve()
    await attach
    await first
    expect(firstSettled).toBe('resolved')
  })

  it('established-mode detach → attach rebuilds in the SAME mode with the retained path', async () => {
    const transport = {}
    const { coordinator, internals } = makeCoordinator({
      getTransport: () => transport,
    })
    const calls: Array<{ path: string; generation: number }> = []
    internals.initStorage = (path, generation) => {
      calls.push({ path, generation })
      internals.storage = {}
      return Promise.resolve()
    }
    await coordinator.ensureStorage('/base')
    internals.establishedStorageMode = 'grouped'
    expect(calls).toHaveLength(1)

    coordinator.handleDirectTransportDetached()
    expect(coordinator.getStorage()).toBeNull()

    await coordinator.handleDirectTransportAttached()
    expect(calls).toHaveLength(2)
    expect(calls[1].path).toBe('/base')
    expect(internals.establishedStorageMode).toBe('grouped')
    expect(coordinator.getStorage()).not.toBeNull()
  })

  it('a home lookup ended by its port chooses no layout; the next port\'s answer decides', async () => {
    const dead = {
      request: vi.fn(async () => ({ ok: false, error: { code: 'transport_disposed', message: 'port closed' } })),
    }
    let transport: unknown = dead
    const onStorageReady = vi.fn()
    const { coordinator, internals } = makeCoordinator({
      getTransport: () => transport,
      onStorageReady,
    })
    let settled = false
    const first = coordinator.ensureStorage('/base').then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(dead.request).toHaveBeenCalled()
    expect(settled).toBe(false)
    expect(internals.establishedStorageMode).toBeNull()
    expect(coordinator.getStorage()).toBeNull()
    expect(onStorageReady).not.toHaveBeenCalled()

    transport = { request: async () => ({ ok: true, result: '/home/user' }) }
    await coordinator.handleDirectTransportAttached()
    await first
    expect(settled).toBe(true)
    expect(internals.establishedStorageMode).toBe('grouped')
    expect(coordinator.getGroupedStorage()).not.toBeNull()
    expect(onStorageReady).toHaveBeenCalledTimes(1)
  })

  it('a rebuild of an established layout waits for the next port instead of failing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let transport: unknown = null
      const { coordinator, internals } = makeCoordinator({
        getTransport: () => transport,
      })
      internals.establishedStorageMode = 'grouped'

      let outcome: 'pending' | 'resolved' | 'rejected' = 'pending'
      const parked = coordinator.ensureStorage('/base').then(
        () => {
          outcome = 'resolved'
        },
        () => {
          outcome = 'rejected'
        },
      )
      await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS)
      expect(outcome).toBe('pending')
      expect(internals.establishedStorageMode).toBe('grouped')

      transport = { request: async () => ({ ok: true, result: '/home/user' }) }
      await coordinator.handleDirectTransportAttached()
      await parked
      expect(outcome).toBe('resolved')
      // The established layout is never abandoned for a different one.
      expect(internals.establishedStorageMode).toBe('grouped')
      expect(coordinator.getGroupedStorage()).not.toBeNull()
    } finally {
      warn.mockRestore()
    }
  })
})
