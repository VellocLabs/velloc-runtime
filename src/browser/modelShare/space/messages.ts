/**
 * Contract: what two connected members say to each other about a space (F-47).
 * A message that is not understood is left out, and the others of its batch
 * count, so new ones can be added. Streams are named by the fingerprints of
 * who wrote them and whom they are for.
 *
 * Security: what comes from the other side is built again from checked fields;
 * a batch has bounds on its size and on how much it can name.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { isFixedBytes } from '../wire'
import type { StreamName } from './itemStore'
import { ITEM_MAX } from './item'

/** A stream with the number somebody has it up to. */
export type StreamAt = StreamName & { n: number }
export type DigestLine = StreamAt & { sum: string }

export type SpaceMessage =
  /** What the sender has that the other may see. `isReply`: to one of the other's, so it is not replied to, and names only what differs. */
  | { t: 'digest'; space: string; streams: readonly DigestLine[]; isReply: boolean }
  /** Asks for what the other has of each stream beyond the number. */
  | { t: 'want'; space: string; streams: readonly StreamAt[] }
  /** `of`: the streams it is the answer for, each whole beyond the number that was asked from. Without it: what is new. */
  | { t: 'items'; space: string; items: readonly Uint8Array[]; of: readonly StreamAt[] }

/** Longest batch, as the characters of its JSON, and the most messages and streams in one. */
export const BATCH_CHARS_MAX = 64 * 1024
export const BATCH_MESSAGES_MAX = 64
const STREAMS_MAX = 256
const ITEMS_MAX = 256
const N_MAX = 2 ** 32 - 1

type WireStream = readonly [by: string, peer: string, n: number, sum?: string]
const packStream = ({ by, peer, n }: StreamAt): WireStream => [by, peer ?? '', n]

/** As it goes into a frame. */
export function packMessage(message: SpaceMessage): Record<string, unknown> {
  const { t, space } = message
  switch (message.t) {
    case 'digest': return { t, space, streams: message.streams.map(line => [...packStream(line), line.sum]), ...(message.isReply ? { re: 1 } : {}) }
    case 'want': return { t, space, streams: message.streams.map(packStream) }
    case 'items': return { t, space, items: message.items.map(base64UrlEncode), ...(message.of.length > 0 ? { of: message.of.map(packStream) } : {}) }
  }
}

const readStream = (raw: unknown): StreamAt | null => {
  if (!Array.isArray(raw)) return null
  const [by, peer, n] = raw as unknown[]
  if (!isFixedBytes(by, 32) || (peer !== '' && !isFixedBytes(peer, 32))) return null
  return Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= N_MAX ? { by, peer: peer === '' ? null : (peer as string), n: n as number } : null
}

/** Null as soon as one cannot be read, or there are too many. */
function readEach<T>(raw: unknown, most: number, one: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length > most) return null
  const read: T[] = []
  for (const value of raw as unknown[]) {
    const item = one(value)
    if (item === null) return null
    read.push(item)
  }
  return read
}

function readMessage(raw: unknown): SpaceMessage | 'unknown' | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { t, space, streams, items, of, re } = raw as Record<string, unknown>
  if (typeof t !== 'string' || !isFixedBytes(space, 16)) return null
  if (t === 'digest') {
    const lines = readEach(streams, STREAMS_MAX, value => {
      const stream = readStream(value)
      const sum = stream && (value as unknown[])[3]
      return stream && isFixedBytes(sum, 8) ? { ...stream, sum } : null
    })
    return lines && { t, space, streams: lines, isReply: re === 1 }
  }
  if (t === 'want') {
    const wanted = readEach(streams, STREAMS_MAX, readStream)
    return wanted && { t, space, streams: wanted }
  }
  if (t === 'items') {
    const read = readEach(items, ITEMS_MAX, value => (typeof value === 'string' && value.length <= ITEM_MAX * 2 ? base64UrlDecode(value) : null))
    const answered = of === undefined ? [] : readEach(of, STREAMS_MAX, readStream)
    return read && answered && { t, space, items: read, of: answered }
  }
  return 'unknown'
}

/** The messages in `raw`; null when it is no batch, or something in it is not what it says it is. */
export function readBatch(raw: unknown): SpaceMessage[] | null {
  if (!Array.isArray(raw) || raw.length > BATCH_MESSAGES_MAX) return null
  const read = (raw as unknown[]).map(readMessage)
  return read.includes(null) ? null : read.filter((message): message is SpaceMessage => message !== 'unknown')
}
