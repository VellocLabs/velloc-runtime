import { describe, expect, it, vi } from 'vitest'
import { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import type {
  BrowserBridgeRequest,
  BrowserBridgeTransport,
} from '../browser/bridge/browserBridgeProtocol'
import {
  lookUpHostHome,
  resolveHomeDirViaBridge,
  resolveHomeDirViaBridgeShared,
} from '../utils/resolveHomeDirViaBridge'

describe('resolveHomeDirViaBridgeShared', () => {
  it('waits for the host however long it takes, with one request for every caller', async () => {
    vi.useFakeTimers()
    try {
      let asked = 0
      let answer: ((value: unknown) => void) | undefined
      const transport = {
        request: () => {
          asked += 1
          return new Promise(resolve => {
            answer = resolve
          })
        },
      } as unknown as Parameters<typeof resolveHomeDirViaBridgeShared>[0]
      const settled = vi.fn()
      const first = resolveHomeDirViaBridgeShared(transport)
      const second = resolveHomeDirViaBridgeShared(transport)
      void first.then(settled)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(settled).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      answer?.({ ok: true, result: '/home/user' })
      await expect(first).resolves.toBe('/home/user')
      await expect(second).resolves.toBe('/home/user')
      expect(asked).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks again on a later call once the first lookup has failed', async () => {
    let asked = 0
    const transport = {
      request: async () => {
        asked += 1
        if (asked <= 2) throw new Error('transport_disposed')
        return { ok: true as const, result: '/home/user' }
      },
    } as unknown as Parameters<typeof resolveHomeDirViaBridgeShared>[0]
    await expect(resolveHomeDirViaBridgeShared(transport)).resolves.toBeNull()
    await expect(resolveHomeDirViaBridgeShared(transport)).resolves.toBe('/home/user')
    expect(asked).toBe(3)
  })

  it('no transport and no handed-over home is null', async () => {
    await expect(resolveHomeDirViaBridgeShared(undefined)).resolves.toBeNull()
  })
})

// A transport answering each request from `answer`, recording what was asked.
function scriptedTransport(
  answer: (request: BrowserBridgeRequest) => { ok: boolean; result?: unknown },
) {
  const requests: BrowserBridgeRequest[] = []
  const transport = {
    request: async (request: BrowserBridgeRequest) => {
      requests.push(request)
      const { ok, result } = answer(request)
      return ok
        ? { id: request.id, route: request.route, ok: true, result }
        : {
          id: request.id,
          route: request.route,
          ok: false,
          error: { code: 'bridge_timeout', message: 'timed out' },
        }
    },
  } as unknown as BrowserBridgeTransport
  return { transport, requests }
}

describe('resolveHomeDirViaBridge', () => {
  it('never answers the host working directory as the home', async () => {
    const { transport, requests } = scriptedTransport(request =>
      request.route.action === 'cwd'
        ? { ok: true, result: '/browser/cwd' }
        : { ok: false },
    )
    await expect(resolveHomeDirViaBridge(transport)).resolves.toBeNull()
    expect(requests.map(r => r.route.action)).not.toContain('cwd')
  })

  it('asks fs.userHome once more after a failed answer', async () => {
    let calls = 0
    const { transport, requests } = scriptedTransport(request => {
      if (request.route.action !== 'userHome') return { ok: true, result: '/cwd' }
      calls += 1
      return calls === 1 ? { ok: false } : { ok: true, result: '/home/user' }
    })
    await expect(resolveHomeDirViaBridge(transport)).resolves.toBe('/home/user')
    expect(requests.map(r => r.route.action)).toEqual(['userHome', 'userHome'])
  })

  it('gives calls in the same millisecond distinct request ids', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_791_827_617_257)
    try {
      const { transport, requests } = scriptedTransport(() => ({
        ok: true,
        result: '/home/user',
      }))
      await Promise.all([
        resolveHomeDirViaBridge(transport),
        resolveHomeDirViaBridge(transport),
      ])
      expect(new Set(requests.map(r => r.id)).size).toBe(2)
    } finally {
      now.mockRestore()
    }
  })

  // Two sessions booting together share the manager's one host port, whose
  // pending replies are keyed by request id.
  it('two sessions resolving at the same millisecond over one host port both get the home', async () => {
    const channel = new MessageChannel()
    const client = new DirectPortBridgeTransport({
      port: channel.port1,
      requestTimeoutMs: 200,
    })
    channel.port2.addEventListener('message', (event: MessageEvent) => {
      let data = event.data
      if (typeof data === 'string') {
        try { data = JSON.parse(data) } catch { return }
      }
      if (data?.direction !== 'request') return
      channel.port2.postMessage({
        hostBridge: true,
        direction: 'response',
        id: data.id,
        route: data.route,
        ok: true,
        result: data.route.action === 'userHome' ? '/home/user' : '/browser/cwd',
      })
    })
    channel.port2.start()
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_791_827_617_257)
    try {
      const homes = await Promise.all([
        resolveHomeDirViaBridge(client),
        resolveHomeDirViaBridge(client),
      ])
      expect(homes).toEqual(['/home/user', '/home/user'])
    } finally {
      now.mockRestore()
      client.dispose()
      channel.port2.close()
    }
  })
})

describe('lookUpHostHome', () => {
  const transportAnswering = (response: unknown) =>
    ({ request: vi.fn(async () => response) }) as unknown as BrowserBridgeTransport

  it('says the host answered when it names a home, names none, or refuses the question', async () => {
    expect(await lookUpHostHome(transportAnswering({ ok: true, result: '/home/u' }))).toEqual({
      home: '/home/u',
      answered: true,
    })
    expect(await lookUpHostHome(transportAnswering({ ok: true, result: '' }))).toEqual({ home: null, answered: true })
    expect(
      await lookUpHostHome(transportAnswering({ ok: false, error: { code: 'NOT_IMPLEMENTED', message: 'no' } })),
    ).toEqual({ home: null, answered: true })
  })

  it('says the host did not answer when the transport ended, threw, or is absent', async () => {
    expect(
      await lookUpHostHome(transportAnswering({ ok: false, error: { code: 'transport_disposed', message: 'gone' } })),
    ).toEqual({ home: null, answered: false })
    const throwing = {
      request: vi.fn(async () => {
        throw new Error('port closed')
      }),
    } as unknown as BrowserBridgeTransport
    expect(await lookUpHostHome(throwing)).toEqual({ home: null, answered: false })
    expect(await lookUpHostHome(undefined)).toEqual({ home: null, answered: false })
  })
})
