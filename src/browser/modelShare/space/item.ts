/**
 * Contract: one thing a member of a space tells others (F-47), as bytes its
 * author signed. Whoever holds the bytes can check them, from whomever they
 * came, and passes them on as they are.
 *
 * An author numbers what they write in one stream: everything for all members
 * is one stream, and what is for one other member alone is another. `n` only
 * grows, `prev` is the number before it. `kind` and `key` say what of the
 * author's the item is about; a later one of both takes its place. A kind that
 * is not known here is read, kept and passed on like any other.
 *
 * Security: the signature is over every byte before it, under a purpose of its
 * own. The author is in the item as a public key, so that no item needs
 * another one to be checked. Checked is only who wrote it: whether they may is
 * for who reads the store.
 */
import { base64UrlEncode } from '../base64url'
import { fingerprintOf, isSignedWith, type DeviceKey, type SigningPurpose } from '../../deviceKey/deviceKey'
import { LayoutReader, LayoutWriter } from './layout'

const PURPOSE: SigningPurpose = 'share-item-v1'
/** Of the layout below. Bytes that begin with another number are no item of this version. */
const FORMAT = 1
const SIGNATURE_BYTES = 64
const KEY_MAX = 32
export const BODY_MAX = 4096
/** Longest item there is, in bytes. */
export const ITEM_MAX = 1 + 16 + 1 + 65 + 33 + 4 + 4 + 1 + KEY_MAX + 1 + 6 + 2 + BODY_MAX + SIGNATURE_BYTES
const N_MAX = 2 ** 32 - 1

export const KINDS = {
  /** The rules of the space. */
  settings: 1,
  member: 2,
  card: 3,
  /** What passed between the author and one other member. */
  total: 4,
  /** What the author gives one member. */
  grant: 5,
  detail: 6,
  /** The secret of a new epoch, for one member. */
  epochKey: 7,
} as const

export type ItemHead = {
  /** The id of the space, 16 bytes, base64url. */
  space: string
  kind: number
  /** The fingerprint of the one member it is for besides its author; null: for all. */
  peer: string | null
  n: number
  prev: number
  /** Which of the author's things of this kind, up to 32 bytes, base64url. */
  key: string
  /** 0: everyone who may see it keeps it. 1: it is given when asked for. */
  keep: number
  /** Milliseconds, by the author's clock. */
  at: number
  body: Uint8Array
}

export type Item = ItemHead & {
  /** The author's public key, and its fingerprint. */
  author: string
  by: string
  /** The whole item with its signature. */
  bytes: Uint8Array
  /** SHA-256 of `bytes`, base64url. */
  hash: string
}

const signedPart = (author: Uint8Array, { space, kind, peer, n, prev, key, keep, at, body }: ItemHead): Uint8Array => {
  const out = new LayoutWriter().uint(FORMAT, 1).id(space).uint(kind, 1).raw(author).uint(peer === null ? 0 : 1, 1)
  if (peer !== null) out.id(peer)
  const keyBytes = new LayoutWriter().id(key).done()
  if (keyBytes.byteLength > KEY_MAX || body.byteLength > BODY_MAX) throw new RangeError('too long for an item')
  return out.uint(n, 4).uint(prev, 4).sized(keyBytes, 1).uint(keep, 1).uint(at, 6).sized(body, 2).done()
}

const hashOf = async (bytes: Uint8Array): Promise<string> => fingerprintOf(bytes)

export async function signItem(key: Pick<DeviceKey, 'publicKey' | 'publicText' | 'fingerprint' | 'sign'>, head: ItemHead): Promise<Item> {
  const signed = signedPart(key.publicKey, head)
  const bytes = new LayoutWriter().raw(signed).raw(await key.sign(PURPOSE, signed)).done()
  return { ...head, author: key.publicText, by: key.fingerprint, bytes, hash: await hashOf(bytes) }
}

/** What `bytes` say, with nothing checked but their layout; null when they are no item. */
function readHead(bytes: Uint8Array): (ItemHead & { author: Uint8Array }) | null {
  if (bytes.byteLength > ITEM_MAX) return null
  const from = new LayoutReader(bytes)
  if (from.uint(1) !== FORMAT) return null
  const space = from.id(16)
  const kind = from.uint(1)
  const author = from.raw(65)
  const peer = from.uint(1, 1) === 1 ? from.id(32) : null
  const n = from.uint(4)
  const prev = from.uint(4)
  const key = base64UrlEncode(from.sized(1, KEY_MAX))
  const keep = from.uint(1, 1)
  const at = from.uint(6)
  const body = from.sized(2, BODY_MAX)
  // Exactly the signature is left.
  if (from.bad || from.left !== SIGNATURE_BYTES || n === 0 || prev >= n) return null
  return { space, kind, author, peer, n, prev, key, keep, at, body }
}

/** The item in `bytes` when its author signed it; 'newer': of a format that is not known here; null for anything else. */
export async function openItem(bytes: Uint8Array): Promise<Item | 'newer' | null> {
  if (bytes.byteLength > 0 && bytes.byteLength <= ITEM_MAX && bytes[0]! > FORMAT) return 'newer'
  const read = readHead(bytes)
  if (!read) return null
  const { author, ...head } = read
  const end = bytes.byteLength - SIGNATURE_BYTES
  if (!(await isSignedWith(author, PURPOSE, bytes.slice(end), bytes.slice(0, end)))) return null
  return { ...head, author: base64UrlEncode(author), by: await fingerprintOf(author), bytes, hash: await hashOf(bytes) }
}

/**
 * The number of an author's next item after `prev`. It follows the clock, so that an author who lost what they had
 * written does not use a number twice.
 */
export const nextNumber = (prev: number, nowMs: number): number => Math.min(N_MAX, Math.max(prev + 1, Math.floor(nowMs / 1000)))
