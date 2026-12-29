/**
 * Contract: one socket wrapped in the model sharing channel (F-47). The
 * result has the socket surface the frame transport takes: `readyState` is
 * CONNECTING until the handshake is done, then `open` fires; `message` events
 * carry the decrypted data, a string for text and an ArrayBuffer for binary;
 * `close` fires once, with `wasClean` true only when the other side's final
 * record arrived and that record's text as `reason`; a final record that
 * arrives while this side closes counts too. A reason given to `close` is cut
 * to 123 bytes. `bufferedAmount` counts bytes still queued here as well as
 * those in the socket underneath.
 *
 * The socket given is already open and already paired. Inbound messages are
 * handled one at a time in arrival order, and sends leave in call order.
 *
 * Security: nothing is delivered before the handshake has proven the other
 * side, and nothing is delivered or sent after a close. What a side that is
 * not yet proven can make this side hold is bounded: about a thousand
 * messages, one record's worth of bytes. A close code from
 * underneath is reported as received and proves nothing: only a final record
 * shows that the other side finished what it was sending. The reason of a
 * close travels inside the final record and is never given to the socket
 * underneath.
 */
import type { SocketSurface } from '../../runtimeTransport/webSocketTransport'
import { utf8 } from '../bytes'
import { deflateRaw, inflateRaw } from './compression'
import { MAX_MESSAGE_BYTES, MAX_RECORD_PLAINTEXT } from './limits'
import {
  FLAG_BINARY,
  FLAG_COMPRESSED,
  FLAG_FINAL,
  createRecordOpener,
  createRecordSealer,
  type OpenedRecord,
  type RecordOpener,
  type RecordSealer,
} from './records'

export const CLOSE_HANDSHAKE_FAILED = 4410
export const CLOSE_RECORD_UNREADABLE = 4411
export const CLOSE_INFLATE_LIMIT = 4412
export const CLOSE_VERSION_UNSUPPORTED = 4413

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3
/** The relay's answer to a heartbeat; never data of this channel. */
const HEARTBEAT_ANSWER = 'pong'
/** Messages that may wait while the handshake runs: its own, and the records a consumer sends right after its proof. */
const MAX_WAITING_BEFORE_OPEN = 1024
/** What a WebSocket close frame has room for. */
const MAX_CLOSE_REASON_BYTES = 123

export type ChannelOptions = {
  /** Data longer than this is compressed when that makes it shorter. Default 1024 bytes. */
  compressionThreshold?: number
  /** Most bytes one received record may inflate to. Default 16 MiB. */
  inflateLimit?: number
  /** Default 10 seconds, counted from creation. */
  handshakeTimeoutMs?: number
}

/** Ends the channel with `code`; thrown by a handshake step that refuses the other side. */
export class ChannelFailure extends Error {
  constructor(readonly code: number) {
    super(`channel closed ${code}`)
  }
}

/** Raw AES-256-GCM keys for this side's two directions. */
export type DirectionKeys = { send: Uint8Array; receive: Uint8Array }

/**
 * One side's handshake. Each call may send handshake messages; `receive`
 * returns the keys once it is done. `dispose` runs once, when the handshake
 * is over either way, and drops what the handshake held.
 */
export type HandshakeDriver = {
  dispose?(): void
  start?(send: (message: Uint8Array) => void): Promise<void>
  receive(message: Uint8Array, send: (message: Uint8Array) => void): Promise<DirectionKeys | null>
}

export type SecureSocket = {
  socket: SocketSurface
  /** Settles when the handshake does; rejects with a `ChannelFailure` when it fails. */
  opened: Promise<void>
}

type Listener = (event: unknown) => void

function toBytes(data: unknown): { bytes: Uint8Array; binary: boolean } {
  if (typeof data === 'string') return { bytes: utf8(data), binary: false }
  if (data instanceof ArrayBuffer) return { bytes: new Uint8Array(data.slice(0)), binary: true }
  if (ArrayBuffer.isView(data)) {
    return { bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice(), binary: true }
  }
  throw new TypeError('the channel sends strings and byte buffers')
}

/** The reason as bytes, cut between two characters when it is too long. */
function closeReasonBytes(reason: string): Uint8Array {
  const bytes = utf8(reason.slice(0, MAX_CLOSE_REASON_BYTES))
  if (bytes.byteLength <= MAX_CLOSE_REASON_BYTES) return bytes
  let end = MAX_CLOSE_REASON_BYTES
  while ((bytes[end] & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end)
}

export function createSecureSocket(
  under: SocketSurface,
  options: ChannelOptions,
  driver: HandshakeDriver,
): SecureSocket {
  const compressionThreshold = options.compressionThreshold ?? 1024
  const inflateLimit = options.inflateLimit ?? MAX_RECORD_PLAINTEXT
  const listeners = new Map<string, Set<Listener>>()
  let readyState = CONNECTING
  let sealer: RecordSealer | null = null
  let opener: RecordOpener | null = null
  let inbound: Promise<void> = Promise.resolve()
  let outbound: Promise<void> = Promise.resolve()
  let queuedBytes = 0
  let waitingMessages = 0
  let waitingBytes = 0
  let finalReceived = false
  let finalReason = ''

  let settleOpened!: (failure?: ChannelFailure) => void
  const opened = new Promise<void>((resolve, reject) => {
    settleOpened = failure => (failure ? reject(failure) : resolve())
  })
  // A caller that only listens for `close` must not get an unhandled rejection.
  opened.catch(() => undefined)

  const emit = (type: string, event: Record<string, unknown>): void => {
    for (const listener of [...(listeners.get(type) ?? [])]) {
      try {
        listener({ type, ...event })
      } catch (error) {
        // A listener's error is the listener's: later listeners and the close still run.
        console.error('[modelShare] channel listener failed', error)
      }
    }
  }

  const finish = (code: number, wasClean: boolean): void => {
    if (readyState === CLOSED) return
    const wasConnecting = readyState === CONNECTING
    readyState = CLOSED
    clearTimeout(timer)
    under.removeEventListener('message', onUnderMessage as EventListener)
    under.removeEventListener('close', onUnderClose as EventListener)
    sealer = null
    opener = null
    driver.dispose?.()
    if (wasConnecting) settleOpened(new ChannelFailure(code))
    emit('close', { code, reason: wasClean ? finalReason : '', wasClean })
    listeners.clear()
  }

  /** Closes the socket underneath; a code it does not take must not leave it open. */
  const closeUnder = (code: number): void => {
    try {
      under.close(code)
    } catch {
      try {
        under.close()
      } catch {
        /* nothing left to close */
      }
    }
  }

  const fail = (code: number): void => {
    if (readyState === CLOSED) return
    closeUnder(code)
    finish(code, false)
  }

  const sendRaw = (message: Uint8Array): void => {
    if (readyState !== CLOSED) under.send(message as unknown as ArrayBuffer)
  }

  /**
   * Runs `task` after everything that arrived before it; a refusal ends the
   * channel, unless this side is closing it already: the close keeps its code.
   */
  const enqueueInbound = (task: () => Promise<void>): void => {
    inbound = inbound
      .then(async () => {
        if (readyState !== CLOSED) await task()
      })
      .catch((error: unknown) => {
        if (readyState === CLOSING) return
        const fallback = opener ? CLOSE_RECORD_UNREADABLE : CLOSE_HANDSHAKE_FAILED
        fail(error instanceof ChannelFailure ? error.code : fallback)
      })
  }

  /** A record's data, and its text unless it is binary; throws when it cannot be read. */
  const readRecord = async (record: OpenedRecord): Promise<{ data: Uint8Array; binary: boolean; text: string }> => {
    let data = record.data
    if (record.flags & FLAG_COMPRESSED) {
      const inflated = await inflateRaw(data, inflateLimit)
      if (!inflated.ok) {
        throw new ChannelFailure(inflated.reason === 'limit' ? CLOSE_INFLATE_LIMIT : CLOSE_RECORD_UNREADABLE)
      }
      data = inflated.bytes
    }
    const binary = (record.flags & FLAG_BINARY) !== 0
    // Invalid UTF-8 throws here and ends the channel as an unreadable record.
    const text = binary ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    return { data, binary, text }
  }

  const receiveRecord = async (message: Uint8Array): Promise<void> => {
    if (finalReceived) throw new ChannelFailure(CLOSE_RECORD_UNREADABLE)
    const record = await opener!.open(message)
    if (!record) throw new ChannelFailure(CLOSE_RECORD_UNREADABLE)
    const { data, binary, text } = await readRecord(record)
    if (record.flags & FLAG_FINAL) {
      finalReceived = true
      finalReason = text
      return
    }
    if (readyState !== OPEN) return
    emit('message', { data: binary ? data.slice().buffer : text })
  }

  /**
   * While this side closes: opens a record only to see whether it is the other
   * side's final one. Delivers nothing, and one that cannot be read is dropped,
   * so this side's own final record still leaves.
   */
  const noteFinalRecord = async (message: Uint8Array): Promise<void> => {
    if (finalReceived) return
    const record = await opener!.open(message)
    if (!record || !(record.flags & FLAG_FINAL)) return
    const read = await readRecord(record).catch(() => null)
    if (!read) return
    finalReceived = true
    finalReason = read.text
  }

  const establish = async (keys: DirectionKeys): Promise<void> => {
    const [newSealer, newOpener] = await Promise.all([createRecordSealer(keys.send), createRecordOpener(keys.receive)])
    keys.send.fill(0)
    keys.receive.fill(0)
    if (readyState !== CONNECTING) return
    driver.dispose?.()
    sealer = newSealer
    opener = newOpener
    readyState = OPEN
    clearTimeout(timer)
    settleOpened()
    emit('open', {})
  }

  function onUnderMessage(event: { data?: unknown }): void {
    const data = event.data
    if (data === HEARTBEAT_ANSWER) return
    if (readyState === CLOSED) return
    const size = typeof data === 'string' ? data.length : ((data as { byteLength?: number } | null)?.byteLength ?? 0)
    const refusal = opener ? CLOSE_RECORD_UNREADABLE : CLOSE_HANDSHAKE_FAILED
    if (size > MAX_MESSAGE_BYTES) {
      if (readyState !== CLOSING) fail(refusal)
      return
    }
    if (!opener && (waitingMessages >= MAX_WAITING_BEFORE_OPEN || waitingBytes + size > MAX_MESSAGE_BYTES)) {
      fail(refusal)
      return
    }
    waitingMessages += 1
    waitingBytes += size
    enqueueInbound(async () => {
      waitingMessages -= 1
      waitingBytes -= size
      let message: Uint8Array
      if (data instanceof ArrayBuffer) message = new Uint8Array(data)
      else if (ArrayBuffer.isView(data)) message = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      else if (readyState === CLOSING) return
      else throw new ChannelFailure(opener ? CLOSE_RECORD_UNREADABLE : CLOSE_HANDSHAKE_FAILED)
      if (readyState === CLOSING) {
        await noteFinalRecord(message)
        return
      }
      if (opener) {
        await receiveRecord(message)
        return
      }
      const keys = await driver.receive(message, sendRaw)
      if (keys) await establish(keys)
    })
  }

  function onUnderClose(event: { code?: unknown }): void {
    const code = typeof event?.code === 'number' ? event.code : 1006
    // After what arrived before the close has been handled, so a final record is seen first.
    inbound = inbound.then(() => finish(code, finalReceived))
  }

  const seal = async (flags: number, data: Uint8Array): Promise<Uint8Array> => {
    if (data.byteLength > compressionThreshold) {
      const packed = await deflateRaw(data)
      if (packed.byteLength < data.byteLength) return sealer!.seal(flags | FLAG_COMPRESSED, packed)
    }
    return sealer!.seal(flags, data)
  }

  /** Runs `task` after every send called before it. */
  const enqueueOutbound = (task: () => Promise<void>): void => {
    outbound = outbound.then(task).catch(() => fail(CLOSE_RECORD_UNREADABLE))
  }

  const surface = {
    get readyState(): number {
      return readyState
    },
    get bufferedAmount(): number {
      return under.bufferedAmount + queuedBytes
    },
    binaryType: 'arraybuffer' as BinaryType,
    send(data: unknown): void {
      if (readyState === CONNECTING) throw new Error('the channel is not open yet')
      if (readyState !== OPEN) return
      const { bytes, binary } = toBytes(data)
      if (bytes.byteLength + 1 > MAX_RECORD_PLAINTEXT) throw new RangeError('data too large for one record')
      queuedBytes += bytes.byteLength
      enqueueOutbound(async () => {
        try {
          if (!sealer) return
          const record = await seal(binary ? FLAG_BINARY : 0, bytes)
          sendRaw(record)
        } finally {
          queuedBytes -= bytes.byteLength
        }
      })
    },
    close(code = 1000, reason = ''): void {
      if (readyState === CLOSING || readyState === CLOSED) return
      if (readyState === CONNECTING) {
        fail(code)
        return
      }
      readyState = CLOSING
      enqueueOutbound(async () => {
        if (!sealer) return
        sendRaw(await seal(FLAG_FINAL, closeReasonBytes(reason)))
        closeUnder(code)
        // After what already arrived has been opened, so a final record among it is seen.
        inbound = inbound.then(() => finish(code, finalReceived))
      })
    },
    addEventListener(type: string, listener: Listener): void {
      let set = listeners.get(type)
      if (!set) listeners.set(type, (set = new Set()))
      set.add(listener)
    },
    removeEventListener(type: string, listener: Listener): void {
      listeners.get(type)?.delete(listener)
    },
  }

  under.binaryType = 'arraybuffer'
  under.addEventListener('message', onUnderMessage as EventListener)
  under.addEventListener('close', onUnderClose as EventListener)
  const timer = setTimeout(() => {
    if (readyState === CONNECTING) fail(CLOSE_HANDSHAKE_FAILED)
  }, options.handshakeTimeoutMs ?? 10_000)
  if (driver.start) enqueueInbound(() => driver.start!(sendRaw))

  return { socket: surface as unknown as SocketSurface, opened }
}
