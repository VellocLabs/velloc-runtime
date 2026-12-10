/**
 * (P-3) Large topic events reach a websocket client that lists `packedEvents`
 * as a gzip blob: the envelope keeps its place in the frame order, the payload
 * arrives intact, and later events of the same topic are delivered after it.
 */
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import {
  PACKED_EVENT_MIN_BYTES,
  encodeFrame,
  packPayload,
  readFrame,
  unpackPayload,
  type BlobChunkHeader,
  type EvtFrame,
  type Frame,
} from '../browser/runtimeProtocol'
import { ListenerSet, type FrameTransport } from '../browser/runtimeTransport'
import { CapabilityRegistry, ConnectionHub, TopicBroker, type RuntimeContext } from '../browser/runtimeHub'
import { createPairingTable } from '../browser/runtimeHub/pairingTable'
import { connectRuntime } from '../browser/runtimeClient'

const flush = async (rounds = 20) => {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>(r => setTimeout(r, 0))
}

type End = FrameTransport & {
  /** Corrupts outgoing blob chunks while > 0, one blob at a time. */
  corruptBlobs: number
  sent: Frame[]
  peer: End | null
  frames: ListenerSet<[Frame]>
  chunks: ListenerSet<[BlobChunkHeader, Uint8Array]>
}

function loopback(): { client: End; server: End } {
  const makeEnd = (): End => {
    const end = {
      kind: 'websocket' as const,
      limits: { chunkBytes: 4096, windowChunks: 8 },
      corruptBlobs: 0,
      sent: [] as Frame[],
      peer: null as End | null,
      frames: new ListenerSet<[Frame]>(),
      chunks: new ListenerSet<[BlobChunkHeader, Uint8Array]>(),
      bufferedBytes: () => 0,
      send(frame: Frame) {
        end.sent.push(frame)
        // Through the wire form, so the receive gate sees what a socket would carry.
        const wire = readFrame(JSON.parse(encodeFrame(frame)))
        const peer = end.peer
        if (wire) queueMicrotask(() => peer?.frames.emit(wire))
      },
      sendBlobChunk(header: BlobChunkHeader, bytes: Uint8Array) {
        const peer = end.peer
        const copy = end.corruptBlobs > 0 ? new Uint8Array(bytes.byteLength).fill(7) : bytes.slice()
        if (header.last && end.corruptBlobs > 0) end.corruptBlobs -= 1
        queueMicrotask(() => peer?.chunks.emit(header, copy))
      },
      onFrame: (l: (f: Frame) => void) => end.frames.add(l),
      onBlobChunk: (l: (h: BlobChunkHeader, b: Uint8Array) => void) => end.chunks.add(l),
      onClosed: () => () => {},
      close() {},
    } as End
    return end
  }
  const client = makeEnd()
  const server = makeEnd()
  client.peer = server
  server.peer = client
  return { client, server }
}

const TOPIC = 'test/packed'

function makeServer() {
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker({ ringBytes: 64 * 1024 * 1024 })
  broker.registerProvider({
    matches: topic => topic === TOPIC,
    authorize: () => true,
    async *snapshot() {},
  })
  const context: RuntimeContext = {
    fs: {} as RuntimeFs, host: null, homeDir: '/h',
    publish: (id, payload, opts) => broker.publish(id, payload, opts),
    connections: () => hub.list(),
    webUiBridge: { homeDir: '/h', fs: {} as RuntimeFs, broadcastEvent: vi.fn(), directBridge: null },
  }
  const pairings = createPairingTable()
  const hub = new ConnectionHub({
    registry, broker, context, runtimeVersion: 'rc-packed', bootstrap: () => undefined, pairings,
  })
  return { hub, broker, pairings }
}

function bigPayload(): { messages: Array<{ uuid: string; text: string }> } {
  const messages = []
  for (let i = 0; i < 400; i += 1) messages.push({ uuid: `m-${i}`, text: `row ${i} `.repeat(120) })
  return { messages }
}

async function pairedClient() {
  const server = makeServer()
  const pairing = server.pairings.start({ mode: 'control', sessions: 'all' })
  const { client, server: serverEnd } = loopback()
  server.hub.attach(serverEnd)
  const connection = await connectRuntime({
    transport: client,
    client: { clientId: 'device-packed', kind: 'browser' },
    auth: { mode: 'pair', pairId: pairing.pairId },
    pairSecret: pairing.secret,
  })
  return { ...server, connection, client, serverEnd }
}

describe('packed payloads', () => {
  it('round-trips through gzip and shrinks a repetitive payload', async () => {
    const payload = bigPayload()
    const bytes = await packPayload(payload)
    expect(bytes.byteLength).toBeLessThan(JSON.stringify(payload).length / 4)
    expect(await unpackPayload(bytes)).toEqual(payload)
  })

  it('rejects bytes that are not gzip', async () => {
    await expect(unpackPayload(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow()
  })

  it('the receive gate drops unknown features and malformed packed refs', () => {
    const hello = readFrame({
      kind: 'hello', v: 1, client: { clientId: 'c', kind: 'browser' }, auth: { mode: 'local' },
      features: ['packedEvents', 'somethingNewer'],
    })
    expect(hello && hello.kind === 'hello' ? hello.features : null).toEqual(['packedEvents'])
    const evt = { kind: 'evt', topic: TOPIC, seq: 1, form: 'delta', payload: null }
    expect(readFrame({ ...evt, packed: { $blob: 'b1', encoding: 'gzip-json' } })).not.toBeNull()
    expect(readFrame({ ...evt, packed: { $blob: 'b1', encoding: 'zstd' } })).toBeNull()
    expect(readFrame({ ...evt, packed: { encoding: 'gzip-json' } })).toBeNull()
  })
})

describe('packed events over a paired websocket', () => {
  it('delivers a large event intact, sent as an envelope plus blob, and keeps topic order', async () => {
    const { broker, connection, serverEnd } = await pairedClient()
    const received: unknown[] = []
    connection.subscribe(TOPIC, event => {
      if (event.form !== 'snapshot') received.push(event.payload)
    })
    await flush()

    const large = bigPayload()
    broker.publish(TOPIC, large, { type: 'worker.messages' })
    broker.publish(TOPIC, { small: 1 }, { type: 'worker.state' })
    await flush(60)

    expect(received).toEqual([large, { small: 1 }])
    const evts = serverEnd.sent.filter((f): f is EvtFrame => f.kind === 'evt' && f.topic === TOPIC && f.form !== 'snapshot')
    expect(evts[0]?.packed?.encoding).toBe('gzip-json')
    expect(evts[0]?.payload).toBeNull()
    expect(evts[1]?.packed).toBeUndefined()
    expect(evts[1]?.payload).toEqual({ small: 1 })
  })

  it('recovers a packed event whose blob does not inflate, delivering each event once and in order', async () => {
    const { broker, connection, serverEnd } = await pairedClient()
    const received: unknown[] = []
    connection.subscribe(TOPIC, event => {
      if (event.form !== 'snapshot') received.push(event.payload)
    })
    await flush()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      serverEnd.corruptBlobs = 1
      const large = bigPayload()
      broker.publish(TOPIC, large, { type: 'worker.messages' })
      broker.publish(TOPIC, { after: 1 })
      await flush(120)
      expect(warn).toHaveBeenCalled()
      // Re-read from just before the lost seq: the broker replays it (packed again, intact).
      expect(received).toEqual([large, { after: 1 }])
    } finally {
      warn.mockRestore()
    }
  })

  it('a pack that fails on the hub reaches the client as a loss it recovers from', async () => {
    const { broker, connection } = await pairedClient()
    const received: unknown[] = []
    connection.subscribe(TOPIC, event => {
      if (event.form !== 'snapshot') received.push(event.payload)
    })
    await flush()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const original = globalThis.CompressionStream
    let failures = 1
    vi.stubGlobal('CompressionStream', function (this: unknown, format: CompressionFormat) {
      if (failures > 0) {
        failures -= 1
        throw new Error('compression unavailable')
      }
      return new original(format)
    })
    try {
      const large = bigPayload()
      broker.publish(TOPIC, large)
      await flush(120)
      expect(received).toEqual([large])
    } finally {
      vi.unstubAllGlobals()
      warn.mockRestore()
    }
  })

  it('sends small events inline', async () => {
    const { broker, connection, serverEnd } = await pairedClient()
    const received: unknown[] = []
    connection.subscribe(TOPIC, event => {
      if (event.form !== 'snapshot') received.push(event.payload)
    })
    await flush()
    const payload = { text: 'x'.repeat(1000) }
    expect(JSON.stringify(payload).length).toBeLessThan(PACKED_EVENT_MIN_BYTES)
    broker.publish(TOPIC, payload)
    await flush()
    expect(received).toEqual([payload])
    expect(serverEnd.sent.some(f => f.kind === 'evt' && f.packed !== undefined)).toBe(false)
  })

  it('never packs for a client whose hello did not list the feature', async () => {
    const { hub, broker, pairings } = makeServer()
    const pairing = pairings.start({ mode: 'control', sessions: 'all' })
    const { client, server: serverEnd } = loopback()
    hub.attach(serverEnd)
    const original = globalThis.DecompressionStream
    // A client without DecompressionStream does not offer the feature.
    vi.stubGlobal('DecompressionStream', undefined)
    try {
      const connection = await connectRuntime({
        transport: client,
        client: { clientId: 'device-plain', kind: 'browser' },
        auth: { mode: 'pair', pairId: pairing.pairId },
        pairSecret: pairing.secret,
      })
      const hello = client.sent.find(f => f.kind === 'hello')
      expect(hello && hello.kind === 'hello' ? hello.features : 'missing').toBeUndefined()
      const received: unknown[] = []
      connection.subscribe(TOPIC, event => {
        if (event.form !== 'snapshot') received.push(event.payload)
      })
      await flush()
      const large = bigPayload()
      broker.publish(TOPIC, large)
      await flush()
      expect(received).toEqual([large])
      expect(serverEnd.sent.some(f => f.kind === 'evt' && f.packed !== undefined)).toBe(false)
    } finally {
      vi.stubGlobal('DecompressionStream', original)
      vi.unstubAllGlobals()
    }
  })
})
