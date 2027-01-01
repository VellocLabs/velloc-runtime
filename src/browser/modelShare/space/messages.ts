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
  /** Names what is new at the sender, up to each number, to somebody who gets it whole from others. */
  | { t: 'have'; space: string; streams: readonly StreamAt[] }
  /** What is new is to be named to the sender from now on, or to be sent whole again. */
  | { t: 'prune'; space: string }
  | { t: 'graft'; space: string }
  /** Whom else the sender is connected to, and whether directly. Each says all of it, and the one with the highest `n` holds. */
  | { t: 'peers'; space: string; n: number; peers: readonly { member: string; isDirect: boolean }[] }
  /**
   * A part of what `from` sends to `to` over somebody connected to both. `id`: which of their connections, 8 bytes, which
   * `isOpening` begins and `end` ends, with a close code. `isMore`: the next part belongs to the same message.
   */
  | { t: 'via'; space: string; from: string; to: string; id: string; isOpening: boolean; data: Uint8Array; isMore: boolean; end: number | null }

/** Longest batch, as the characters of its JSON, and the most messages and streams in one. */
export const BATCH_CHARS_MAX = 64 * 1024
export const BATCH_MESSAGES_MAX = 64
const STREAMS_MAX = 256
const ITEMS_MAX = 256
const N_MAX = 2 ** 32 - 1
const PEERS_MAX = 64
const PART_CHARS_MAX = 44 * 1024

type WireStream = readonly [by: string, peer: string, n: number, sum?: string]
const packStream = ({ by, peer, n }: StreamAt): WireStream => [by, peer ?? '', n]

/** As it goes into a frame. */
export function packMessage(message: SpaceMessage): Record<string, unknown> {
  const { t, space } = message
  switch (message.t) {
    case 'digest': return { t, space, streams: message.streams.map(line => [...packStream(line), line.sum]), ...(message.isReply ? { re: 1 } : {}) }
    case 'want':
    case 'have': return { t, space, streams: message.streams.map(packStream) }
    case 'prune':
    case 'graft': return { t, space }
    case 'peers': return { t, space, n: message.n, peers: message.peers.map(({ member, isDirect }) => [member, isDirect ? 1 : 0]) }
    case 'via': {
      const { from, to, id, isOpening, data, isMore, end } = message
      return {
        t, space, from, to, id, ...(data.byteLength > 0 ? { data: base64UrlEncode(data) } : {}),
        ...(isOpening ? { open: 1 } : {}), ...(isMore ? { more: 1 } : {}), ...(end !== null ? { end } : {}),
      }
    }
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
  const { t, space, streams, items, of, re, peers } = raw as Record<string, unknown>
  if (typeof t !== 'string' || !isFixedBytes(space, 16)) return null
  if (t === 'digest') {
    const lines = readEach(streams, STREAMS_MAX, value => {
      const stream = readStream(value)
      const sum = stream && (value as unknown[])[3]
      return stream && isFixedBytes(sum, 8) ? { ...stream, sum } : null
    })
    return lines && { t, space, streams: lines, isReply: re === 1 }
  }
  if (t === 'want' || t === 'have') {
    const wanted = readEach(streams, STREAMS_MAX, readStream)
    return wanted && { t, space, streams: wanted }
  }
  if (t === 'items') {
    const read = readEach(items, ITEMS_MAX, value => (typeof value === 'string' && value.length <= ITEM_MAX * 2 ? base64UrlDecode(value) : null))
    const answered = of === undefined ? [] : readEach(of, STREAMS_MAX, readStream)
    return read && answered && { t, space, items: read, of: answered }
  }
  if (t === 'prune') return { t, space }
  if (t === 'graft') return { t, space }
  if (t === 'peers') {
    const read = readEach(peers, PEERS_MAX, value => {
      const [member, way] = Array.isArray(value) ? (value as unknown[]) : []
      return isFixedBytes(member, 32) ? { member, isDirect: way === 1 } : null
    })
    const { n } = raw as { n?: unknown }
    return read && Number.isSafeInteger(n) && (n as number) >= 0 ? { t, space, n: n as number, peers: read } : null
  }
  return t === 'via' ? readVia(raw as Record<string, unknown>, space) : 'unknown'
}

function readVia({ from, to, id, data, open, more, end }: Record<string, unknown>, space: string): SpaceMessage | null {
  if (!isFixedBytes(from, 32) || !isFixedBytes(to, 32) || !isFixedBytes(id, 8)) return null
  const bytes = data === undefined ? new Uint8Array(0) : typeof data === 'string' && data.length <= PART_CHARS_MAX ? base64UrlDecode(data) : null
  const isEnd = end !== undefined
  if (!bytes || (isEnd && !(Number.isInteger(end) && (end as number) >= 1000 && (end as number) <= 4999))) return null
  return { t: 'via', space, from, to, id, isOpening: open === 1, data: bytes, isMore: more === 1, end: isEnd ? (end as number) : null }
}

/** The messages in `raw`; null when it is no batch, or something in it is not what it says it is. */
/** Whether a packed batch has to come before those that are sent after it: the parts of what goes over a member have no number. */
export const keepsOrder = (batch: readonly unknown[]): boolean => batch.some(one => (one as { t?: unknown }).t === 'via')

export function readBatch(raw: unknown): SpaceMessage[] | null {
  if (!Array.isArray(raw) || raw.length > BATCH_MESSAGES_MAX) return null
  const read = (raw as unknown[]).map(readMessage)
  return read.includes(null) ? null : read.filter((message): message is SpaceMessage => message !== 'unknown')
}
