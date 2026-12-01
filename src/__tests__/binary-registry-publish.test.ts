import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { BrowserHostBridge } from '../browser/bridge/BrowserHostBridge'
import type { ManagedBinaryRegistryFetch, ManagedBinaryRegistryWire } from '../utils/binaryRegistry'
import {
  ensureBinaryRegistryPublished,
  forgetBinaryRegistryPublishForTesting,
  REGISTRY_FETCH_LIMIT_MS,
  resolvesManagedBinary,
} from '../utils/binaryRegistryPublish'

type RegistryFetchOptions = { fetchImpl?: typeof fetch }

/** The file was read and holds no registry. */
const NONE = { registry: null, answered: true }
/** The file could not be read. */
const UNANSWERED = { registry: null, answered: false }

const registryFetch = vi.hoisted(() => ({
  fetch: vi.fn(
    async (_options?: { fetchImpl?: typeof fetch }): Promise<unknown> => ({ registry: null, answered: true }),
  ),
}))
vi.mock('../utils/binaryRegistry', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/binaryRegistry')>()),
  fetchManagedBinaryRegistryOutcome: (options?: RegistryFetchOptions) => registryFetch.fetch(options),
}))

const fetched = (registry: ManagedBinaryRegistryWire): ManagedBinaryRegistryFetch => ({ registry, answered: true })

const REGISTRY: ManagedBinaryRegistryWire = {
  binaries: [
    {
      id: 'rg',
      assets: [
        {
          platform: 'win32',
          arch: 'x64',
          url: 'https://example.test/rg.zip',
          sha256: 'd0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1',
          format: 'zip',
          member: 'pkg/rg.exe',
        },
      ],
    },
  ],
}

/** A transport that records each asked route and answers from `answer`. */
function recordingTransport(answer: (route: string) => unknown = () => ({ ok: true, result: {} })) {
  const asked: string[] = []
  const transport = {
    request: vi.fn(async (request: { route: { capability: string; action: string } }) => {
      const route = `${request.route.capability}.${request.route.action}`
      asked.push(route)
      return answer(route)
    }),
  } as unknown as BrowserBridgeTransport
  return { transport, asked }
}

let seq = 0
const createRequestId = () => `id-${++seq}`

afterEach(() => {
  forgetBinaryRegistryPublishForTesting()
  registryFetch.fetch.mockReset()
  registryFetch.fetch.mockResolvedValue(NONE)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ensureBinaryRegistryPublished', () => {
  it('fetches and publishes once per runtime, however many uses follow', async () => {
    const { transport, asked } = recordingTransport()
    const fetchRegistry = vi.fn(async () => fetched(REGISTRY))
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(fetchRegistry).toHaveBeenCalledTimes(1)
    expect(asked).toEqual(['model.publishBinaryRegistry'])
  })

  it('uses that arrive while the first is in flight share it', async () => {
    const { transport, asked } = recordingTransport()
    let answer!: (outcome: ManagedBinaryRegistryFetch) => void
    const fetchRegistry = vi.fn(() => new Promise<ManagedBinaryRegistryFetch>(resolve => (answer = resolve)))
    const first = ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    const second = ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    answer(fetched(REGISTRY))
    await Promise.all([first, second])
    expect(fetchRegistry).toHaveBeenCalledTimes(1)
    expect(asked).toEqual(['model.publishBinaryRegistry'])
  })

  it('waits for a registry that arrives late, with no deadline of its own', async () => {
    vi.useFakeTimers()
    const { transport, asked } = recordingTransport()
    let answer!: (outcome: ManagedBinaryRegistryFetch) => void
    const fetchRegistry = () => new Promise<ManagedBinaryRegistryFetch>(resolve => (answer = resolve))
    const settled = vi.fn()
    const pending = ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry }).then(settled)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).not.toHaveBeenCalled()
    answer(fetched(REGISTRY))
    await pending
    expect(asked).toEqual(['model.publishBinaryRegistry'])
  })

  // The shipped registry is empty: the first use must be the only one that
  // pays for finding that out.
  it('a file that was read and holds no registry is final: later uses neither fetch nor publish', async () => {
    const { transport, asked } = recordingTransport()
    const fetchRegistry = vi.fn(async (): Promise<ManagedBinaryRegistryFetch> => NONE)
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(fetchRegistry).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([])
  })

  // A slow or failing origin at the first use must not leave the host on its
  // compiled-in registry for the rest of the runtime's life.
  it('a fetch that did not answer leaves the job open: the next use fetches and publishes', async () => {
    const { transport, asked } = recordingTransport()
    const fetchRegistry = vi.fn(async (): Promise<ManagedBinaryRegistryFetch> => UNANSWERED)
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(asked).toEqual([])
    fetchRegistry.mockRejectedValueOnce(new Error('offline'))
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(asked).toEqual([])
    fetchRegistry.mockResolvedValue(fetched(REGISTRY))
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(fetchRegistry).toHaveBeenCalledTimes(3)
    expect(asked).toEqual(['model.publishBinaryRegistry'])
  })

  it('publishes again on the next use when the host refused the registry', async () => {
    let refuse = true
    const { transport, asked } = recordingTransport(() =>
      refuse ? { ok: false, error: { code: 'x', message: 'x' } } : { ok: true, result: {} },
    )
    const fetchRegistry = vi.fn(async () => fetched(REGISTRY))
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    refuse = false
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    await ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry })
    expect(asked).toEqual(['model.publishBinaryRegistry', 'model.publishBinaryRegistry'])
  })

  // The attempt rides the transport of the session that started it. When
  // that session goes away mid-publish, a session that was waiting on it
  // publishes on its own transport before its tool call goes on.
  it('a waiter publishes on its own transport when the attempt it waited on left the job undone', async () => {
    let failFirst!: (error: Error) => void
    const first = {
      request: vi.fn(() => new Promise<never>((_resolve, reject) => (failFirst = reject))),
    } as unknown as BrowserBridgeTransport
    const second = recordingTransport()
    const fetchRegistry = vi.fn(async () => fetched(REGISTRY))
    const owner = ensureBinaryRegistryPublished({ transport: first, createRequestId, fetchRegistry })
    await vi.waitFor(() => expect(first.request).toHaveBeenCalledTimes(1))
    const waiter = ensureBinaryRegistryPublished({ transport: second.transport, createRequestId, fetchRegistry })
    failFirst(new Error('transport disposed'))
    await Promise.all([owner, waiter])
    expect(second.asked).toEqual(['model.publishBinaryRegistry'])

    // The waiter's publish finished the job.
    await ensureBinaryRegistryPublished({ transport: second.transport, createRequestId, fetchRegistry })
    expect(second.asked).toEqual(['model.publishBinaryRegistry'])
  })

  it('gives the fetch up at its limit, and the wait ends without a registry', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init!.signal!
            signals.push(signal)
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      ),
    )
    registryFetch.fetch.mockImplementation(async options => {
      try {
        await options!.fetchImpl!('https://runtime.test/managed-binaries.json', {})
      } catch {
        return UNANSWERED
      }
      return fetched(REGISTRY)
    })
    const { transport, asked } = recordingTransport()
    const settled = vi.fn()
    const pending = ensureBinaryRegistryPublished({ transport, createRequestId }).then(settled)
    await vi.advanceTimersByTimeAsync(REGISTRY_FETCH_LIMIT_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(true)
    expect(asked).toEqual([])
  })

  it('never rejects: a fetch or a publish that throws ends the wait', async () => {
    const transport = {
      request: vi.fn(async () => {
        throw new Error('port replaced')
      }),
    } as unknown as BrowserBridgeTransport
    await expect(
      ensureBinaryRegistryPublished({ transport, createRequestId, fetchRegistry: async () => fetched(REGISTRY) }),
    ).resolves.toBeUndefined()
    await expect(
      ensureBinaryRegistryPublished({
        transport,
        createRequestId,
        fetchRegistry: async () => {
          throw new Error('offline')
        },
      }),
    ).resolves.toBeUndefined()
  })
})

describe('a host tool that resolves a managed binary', () => {
  it('names Grep and Glob only', () => {
    expect(resolvesManagedBinary('Grep')).toBe(true)
    expect(resolvesManagedBinary('Glob')).toBe(true)
    expect(resolvesManagedBinary('Read')).toBe(false)
    expect(resolvesManagedBinary('Bash')).toBe(false)
  })

  it('waits for the registry to reach the host before its own call, however late that is', async () => {
    vi.useFakeTimers()
    let answer!: (outcome: ManagedBinaryRegistryFetch) => void
    registryFetch.fetch.mockImplementation(
      () => new Promise<ManagedBinaryRegistryFetch>(resolve => (answer = resolve)),
    )
    const { transport, asked } = recordingTransport()
    const bridge = new BrowserHostBridge({ transport })
    const call = bridge.browser.callTool({ name: 'Grep', args: { pattern: 'needle' } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(asked).toEqual([])
    answer(fetched(REGISTRY))
    await call
    expect(asked).toEqual(['model.publishBinaryRegistry', 'files.grep'])

    // The second use does not publish again.
    await bridge.browser.callTool({ name: 'Glob', args: { pattern: '*.ts' } })
    expect(asked).toEqual(['model.publishBinaryRegistry', 'files.grep', 'files.glob'])
  })

  it('a tool that resolves none does not wait and does not fetch', async () => {
    const { transport, asked } = recordingTransport()
    const bridge = new BrowserHostBridge({ transport })
    await bridge.browser.callTool({ name: 'Read', args: { file_path: 'C:\\a.txt' } })
    expect(asked).toEqual(['files.read'])
    expect(registryFetch.fetch).not.toHaveBeenCalled()
  })
})
