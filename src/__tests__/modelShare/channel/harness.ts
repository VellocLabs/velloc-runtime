import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { vi } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import type { SocketSurface } from '../../../browser/runtimeTransport/webSocketTransport'
import { openConsumerChannelWith } from '../../../browser/modelShare/channel/consumerChannel'
import {
  acceptSharerChannel,
  openConsumerChannel,
  type ChannelOptions,
  type ConsumerIdentity,
  type PeerSecret,
  type SharerChannelInit,
} from '../../../browser/modelShare/channel'
import { newDeviceKey } from '../../deviceKey/memoryKeys'

export type Side = 'consumer' | 'sharer'
export type Wired = string | Uint8Array
/** What the path does with one message: the list it passes on in its place. */
export type Tamper = (from: Side, message: Wired, index: number) => Wired[]

type Listener = (event: { type: string; data?: unknown; code?: number }) => void

/** One end of an in-memory connection that behaves like a paired relay connection. */
export class FakeSocket {
  readyState = 1
  bufferedAmount = 0
  binaryType: BinaryType = 'blob'
  /** The code this end closed with, or was closed with. */
  closeCode: number | null = null
  /** Anything beyond the code that a caller gave to `close`. */
  closeExtra: unknown[] = []
  private readonly listeners = new Map<string, Set<Listener>>()

  constructor(
    private readonly link: Link,
    readonly side: Side,
  ) {}

  send(data: unknown): void {
    if (this.readyState !== 1) return
    const message =
      typeof data === 'string'
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : new Uint8Array((data as Uint8Array).buffer, (data as Uint8Array).byteOffset, (data as Uint8Array).byteLength).slice()
    this.link.carry(this.side, message)
  }

  close(code = 1000, ...extra: unknown[]): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closeCode = code
    this.closeExtra = extra
    this.link.closedBy(this.side, code)
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type)
    if (!set) this.listeners.set(type, (set = new Set()))
    set.add(listener)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  /** A message arriving from the path. */
  arrive(message: Wired): void {
    if (this.readyState !== 1) return
    const data = typeof message === 'string' ? message : message.slice().buffer
    for (const listener of [...(this.listeners.get('message') ?? [])]) listener({ type: 'message', data })
  }

  /** The path closing this end. */
  arriveClose(code: number): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closeCode = code
    this.fireClose(code)
  }

  fireOpen(): void {
    for (const listener of [...(this.listeners.get('open') ?? [])]) listener({ type: 'open' })
  }

  fireClose(code: number): void {
    for (const listener of [...(this.listeners.get('close') ?? [])]) listener({ type: 'close', code })
  }

  get surface(): SocketSurface {
    return this as unknown as SocketSurface
  }
}

/** Two ends and the path between them. Messages arrive later than they are sent, in order. */
export class Link {
  readonly consumer = new FakeSocket(this, 'consumer')
  readonly sharer = new FakeSocket(this, 'sharer')
  /** Every message each side put on the path, before any tampering. */
  readonly sent: Record<Side, Wired[]> = { consumer: [], sharer: [] }
  /** What an observer on the path saw, in order: who sent a message of what length, who closed with what. */
  readonly events: string[] = []
  tamper: Tamper | null = null
  private order: Promise<void> = Promise.resolve()

  private end(side: Side): FakeSocket {
    return side === 'consumer' ? this.consumer : this.sharer
  }

  private other(side: Side): FakeSocket {
    return side === 'consumer' ? this.sharer : this.consumer
  }

  private later(step: () => void): void {
    this.order = this.order.then(step)
  }

  carry(from: Side, message: Wired): void {
    const index = this.sent[from].length
    this.sent[from].push(message)
    this.events.push(`${from} sent ${typeof message === 'string' ? 'text' : message.byteLength}`)
    const passed = this.tamper ? this.tamper(from, message, index) : [message]
    for (const one of passed) this.later(() => this.other(from).arrive(one))
  }

  /** As the relay does it: the other end gets the code only when it is 1000 or one of the channel's. */
  closedBy(side: Side, code: number): void {
    const passed = code === 1000 || (code >= 4410 && code <= 4499) ? code : 1000
    this.events.push(`${side} closed ${code}`)
    this.later(() => {
      this.end(side).fireClose(code)
      this.other(side).arriveClose(passed)
    })
  }

  /** The path puts a message of its own in front of `to`. */
  inject(to: Side, message: Wired): void {
    this.later(() => this.end(to).arrive(message))
  }

  /** The path closes both ends. */
  cut(code = 1000): void {
    this.later(() => {
      this.consumer.arriveClose(code)
      this.sharer.arriveClose(code)
    })
  }
}

export type Recorder = {
  messages: unknown[]
  opens: number
  closes: Array<{ code: number; reason: string; wasClean: boolean }>
}

export function record(socket: SocketSurface): Recorder {
  const seen: Recorder = { messages: [], opens: 0, closes: [] }
  socket.addEventListener('open', () => {
    seen.opens += 1
  })
  socket.addEventListener('message', event => {
    seen.messages.push((event as MessageEvent).data)
  })
  socket.addEventListener('close', event => {
    const { code, reason, wasClean } = event as CloseEvent
    seen.closes.push({ code, reason, wasClean })
  })
  return seen
}

export const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 4000, interval: 5 })

/** Long enough for anything already in flight to have arrived. */
export const quiet = (ms = 60): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

export const fill = (length: number, seed: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (seed + index * 13) & 0xff)

export const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../g) ?? [], pair => Number.parseInt(pair, 16))

export const text = (value: string): Uint8Array => new TextEncoder().encode(value)

export type Party = {
  sharer: DeviceKey
  fingerprint: Uint8Array
  consumer: DeviceKey
  credentialId: Uint8Array
  inviteId: Uint8Array
  redeemCode: Uint8Array
}

export async function makeParty(): Promise<Party> {
  const sharer = await newDeviceKey()
  return {
    sharer,
    fingerprint: new Uint8Array(await crypto.subtle.digest('SHA-256', sharer.publicKey as BufferSource)),
    consumer: await newDeviceKey(),
    credentialId: fill(16, 3),
    inviteId: fill(16, 77),
    redeemCode: fill(16, 150),
  }
}

export function lookupFor(party: Party): SharerChannelInit['lookup'] {
  return (mode, id): PeerSecret | null => {
    const known = mode === 0 ? party.credentialId : party.inviteId
    if (id.byteLength !== known.byteLength || !id.every((byte, index) => byte === known[index])) return null
    return mode === 0
      ? { kind: 'deviceKey', publicKey: party.consumer.publicKey }
      : { kind: 'redeemCode', code: party.redeemCode }
  }
}

export function identityOf(party: Party, kind: 'credential' | 'redeem'): ConsumerIdentity {
  return kind === 'credential'
    ? { kind, key: party.consumer, credentialId: party.credentialId }
    : { kind, key: party.consumer, inviteId: party.inviteId, redeemCode: party.redeemCode }
}

export type Session = {
  link: Link
  consumer: SocketSurface
  sharer: SocketSurface
  consumerSeen: Recorder
  sharerSeen: Recorder
  consumerHandshake: Promise<void>
  sharerHandshake: Promise<{ mode: number; id: Uint8Array; publicKey: Uint8Array }>
}

export type SessionSetup = {
  kind?: 'credential' | 'redeem'
  options?: ChannelOptions
  tamper?: Tamper
  identity?: ConsumerIdentity
  fingerprint?: Uint8Array
  sharerKey?: DeviceKey
  lookup?: SharerChannelInit['lookup']
}

/** Both ends wrapped in the channel over one link. */
export function startSession(party: Party, setup: SessionSetup = {}): Session {
  const link = new Link()
  link.tamper = setup.tamper ?? null
  const sharer = acceptSharerChannel(link.sharer.surface, {
    ...setup.options,
    key: setup.sharerKey ?? party.sharer,
    lookup: setup.lookup ?? lookupFor(party),
  })
  const consumer = openConsumerChannel(link.consumer.surface, {
    ...setup.options,
    identity: setup.identity ?? identityOf(party, setup.kind ?? 'credential'),
    sharerFingerprint: setup.fingerprint ?? party.fingerprint,
  })
  return {
    link,
    consumer: consumer.socket,
    sharer: sharer.socket,
    consumerSeen: record(consumer.socket),
    sharerSeen: record(sharer.socket),
    consumerHandshake: consumer.handshake,
    sharerHandshake: sharer.handshake,
  }
}

export async function openSession(party: Party, setup: SessionSetup = {}): Promise<Session> {
  const session = startSession(party, setup)
  await Promise.all([session.consumerHandshake, session.sharerHandshake])
  return session
}

export type ChannelVectors = {
  sharerKey: { privateJwk: JsonWebKey; publicRaw: string; fingerprint: string }
  consumerKey: { privateJwk: JsonWebKey; publicRaw: string }
  consumerEphemeral: { privateJwk: JsonWebKey; publicJwk: JsonWebKey }
  sharerEphemeral: { privateJwk: JsonWebKey; publicJwk: JsonWebKey }
  consumerNonce: string
  sharerNonce: string
  redeemCode: string
  handshakes: Array<{
    mode: 0 | 1
    id: string
    clientHello: string
    serverHello: string
    clientFinish: string
    t0: string
    t1: string
    t2: string
    t3: string
    sharerSignature: string
    consumerSignature: string
    sharedSecret: string
    handshakeKeyConsumerToSharer: string
    handshakeKeySharerToConsumer: string
    keyConsumerToSharer: string
    keySharerToConsumer: string
  }>
  records: Array<{
    handshake: number
    direction: 'consumerToSharer' | 'sharerToConsumer'
    sequence: number
    flags: number
    data: string
    sealedData: string
    record: string
  }>
}

export const vectors: ChannelVectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../browser/modelShare/channel/vectors/channel-v2.json', import.meta.url)),
    'utf8',
  ),
)

export async function ephemeralFromVectors(which: 'consumerEphemeral' | 'sharerEphemeral'): Promise<CryptoKeyPair> {
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const
  return {
    privateKey: await crypto.subtle.importKey('jwk', vectors[which].privateJwk, ECDH, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('jwk', vectors[which].publicJwk, ECDH, true, []),
  }
}

/**
 * A consumer channel whose other end is played by the test with the recorded
 * handshake, so the test holds both record keys and can put any record on the
 * path.
 */
export async function scriptedConsumer(options: ChannelOptions = {}): Promise<{
  link: Link
  socket: SocketSurface
  seen: Recorder
  keyToConsumer: Uint8Array
  keyFromConsumer: Uint8Array
}> {
  const recorded = vectors.handshakes[1]
  const link = new Link()
  const consumer = openConsumerChannelWith(
    link.consumer.surface,
    {
      ...options,
      identity: {
        kind: 'redeem',
        // Signatures differ each time, so the recorded one is given back.
        key: { publicKey: hexBytes(vectors.consumerKey.publicRaw), sign: async () => hexBytes(recorded.consumerSignature) },
        inviteId: hexBytes(recorded.id),
        redeemCode: hexBytes(vectors.redeemCode),
      },
      sharerFingerprint: hexBytes(vectors.sharerKey.fingerprint),
    },
    { ephemeralKeyPair: await ephemeralFromVectors('consumerEphemeral'), nonce: hexBytes(vectors.consumerNonce) },
  )
  const seen = record(consumer.socket)
  await until(() => {
    if (link.sent.consumer.length < 1) throw new Error('no hello yet')
  })
  link.sharer.send(hexBytes(recorded.serverHello))
  await consumer.handshake
  return {
    link,
    socket: consumer.socket,
    seen,
    keyToConsumer: hexBytes(recorded.keySharerToConsumer),
    keyFromConsumer: hexBytes(recorded.keyConsumerToSharer),
  }
}
