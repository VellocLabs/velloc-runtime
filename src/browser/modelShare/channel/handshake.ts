/**
 * Contract: the messages and key schedule of the model sharing channel's
 * handshake (F-47), as pure functions over bytes. Decoders return null for a
 * message of the wrong type, length or layout; nothing here touches a socket.
 *
 * Security: both transcript hashes cover every byte either side sent, so a
 * change to the version, mode, id, either ephemeral key, either nonce or the
 * sharer's long-term key changes the keys and the proofs.
 */
import { concatBytes, source, utf8 } from '../bytes'

export const CHANNEL_LABEL = utf8('velloc-share-channel-v1')
export const CHANNEL_VERSION = 1

export const TYPE_CLIENT_HELLO = 0x01
export const TYPE_SERVER_HELLO = 0x02
export const TYPE_CLIENT_FINISH = 0x03

export const MODE_CREDENTIAL = 0
export const MODE_REDEEM = 1
export type ChannelMode = typeof MODE_CREDENTIAL | typeof MODE_REDEEM

const POINT_BYTES = 65
const NONCE_BYTES = 32
const SIGNATURE_BYTES = 64
const MAC_BYTES = 32
const SERVER_HELLO_UNSIGNED_BYTES = 1 + POINT_BYTES + POINT_BYTES + NONCE_BYTES

const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const
const P256_ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const
const P256_ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const

export type ClientHello = {
  mode: ChannelMode
  id: Uint8Array
  ephemeralPublic: Uint8Array
  nonce: Uint8Array
}

export type ServerHello = {
  longTermPublic: Uint8Array
  ephemeralPublic: Uint8Array
  nonce: Uint8Array
  signature: Uint8Array
  /** The message without its signature, as the first transcript hash covers it. */
  unsigned: Uint8Array
}

export function encodeClientHello(hello: ClientHello): Uint8Array {
  if (hello.id.byteLength < 1 || hello.id.byteLength > 32) throw new RangeError('id length')
  if (hello.ephemeralPublic.byteLength !== POINT_BYTES || hello.nonce.byteLength !== NONCE_BYTES) {
    throw new RangeError('hello field length')
  }
  return concatBytes(
    Uint8Array.of(TYPE_CLIENT_HELLO, CHANNEL_VERSION, hello.mode, hello.id.byteLength),
    hello.id,
    hello.ephemeralPublic,
    hello.nonce,
    Uint8Array.of(0, 0),
  )
}

/** The version a ClientHello announces, or null when the message is not one. */
export function clientHelloVersion(bytes: Uint8Array): number | null {
  return bytes.byteLength >= 2 && bytes[0] === TYPE_CLIENT_HELLO ? bytes[1] : null
}

export function decodeClientHello(bytes: Uint8Array): ClientHello | null {
  if (clientHelloVersion(bytes) !== CHANNEL_VERSION || bytes.byteLength < 4) return null
  const mode = bytes[2]
  const idLength = bytes[3]
  if (mode !== MODE_CREDENTIAL && mode !== MODE_REDEEM) return null
  if (idLength < 1 || idLength > 32) return null
  if (bytes.byteLength !== 4 + idLength + POINT_BYTES + NONCE_BYTES + 2) return null
  const idEnd = 4 + idLength
  const keyEnd = idEnd + POINT_BYTES
  const nonceEnd = keyEnd + NONCE_BYTES
  // The attestation is reserved: its length must be zero.
  if (bytes[nonceEnd] !== 0 || bytes[nonceEnd + 1] !== 0) return null
  return {
    mode,
    id: bytes.slice(4, idEnd),
    ephemeralPublic: bytes.slice(idEnd, keyEnd),
    nonce: bytes.slice(keyEnd, nonceEnd),
  }
}

export function encodeServerHelloUnsigned(
  longTermPublic: Uint8Array,
  ephemeralPublic: Uint8Array,
  nonce: Uint8Array,
): Uint8Array {
  if (longTermPublic.byteLength !== POINT_BYTES || ephemeralPublic.byteLength !== POINT_BYTES) {
    throw new RangeError('public key length')
  }
  if (nonce.byteLength !== NONCE_BYTES) throw new RangeError('nonce length')
  return concatBytes(Uint8Array.of(TYPE_SERVER_HELLO), longTermPublic, ephemeralPublic, nonce)
}

export function decodeServerHello(bytes: Uint8Array): ServerHello | null {
  if (bytes.byteLength !== SERVER_HELLO_UNSIGNED_BYTES + SIGNATURE_BYTES || bytes[0] !== TYPE_SERVER_HELLO) return null
  return {
    longTermPublic: bytes.slice(1, 1 + POINT_BYTES),
    ephemeralPublic: bytes.slice(1 + POINT_BYTES, 1 + 2 * POINT_BYTES),
    nonce: bytes.slice(1 + 2 * POINT_BYTES, SERVER_HELLO_UNSIGNED_BYTES),
    signature: bytes.slice(SERVER_HELLO_UNSIGNED_BYTES),
    unsigned: bytes.slice(0, SERVER_HELLO_UNSIGNED_BYTES),
  }
}

export function encodeClientFinish(proof: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(TYPE_CLIENT_FINISH), proof)
}

/** The proof a ClientFinish carries for `mode`, or null when its type or length is wrong. */
export function decodeClientFinish(bytes: Uint8Array, mode: ChannelMode): Uint8Array | null {
  const proofBytes = mode === MODE_CREDENTIAL ? SIGNATURE_BYTES : MAC_BYTES
  if (bytes.byteLength !== 1 + proofBytes || bytes[0] !== TYPE_CLIENT_FINISH) return null
  return bytes.slice(1)
}

/** SHA-256 over the label and the handshake messages given, in order. */
export async function transcriptHash(...messages: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', source(concatBytes(CHANNEL_LABEL, ...messages))))
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', source(bytes)))
}

export async function generateEphemeralKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(P256_ECDH, false, ['deriveBits'])
}

export async function exportPublicKey(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key))
}

/** Throws when `raw` is not a point on the curve. */
export async function importVerifyKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', source(raw), P256_ECDSA, false, ['verify'])
}

export async function signTranscript(key: CryptoKey, hash: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign(ECDSA, key, source(hash)))
}

export async function verifyTranscript(key: CryptoKey, signature: Uint8Array, hash: Uint8Array): Promise<boolean> {
  return crypto.subtle.verify(ECDSA, key, source(signature), source(hash))
}

async function redeemKey(redeemCode: Uint8Array, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', source(redeemCode), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

export async function redeemProof(redeemCode: Uint8Array, hash: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await redeemKey(redeemCode, 'sign'), source(hash)))
}

export async function verifyRedeemProof(redeemCode: Uint8Array, proof: Uint8Array, hash: Uint8Array): Promise<boolean> {
  return crypto.subtle.verify('HMAC', await redeemKey(redeemCode, 'verify'), source(proof), source(hash))
}

/** The 32-byte ECDH result. Throws when `peerPublic` is not a point on the curve. */
export async function sharedSecret(ownPrivate: CryptoKey, peerPublic: Uint8Array): Promise<Uint8Array> {
  const peer = await crypto.subtle.importKey('raw', source(peerPublic), P256_ECDH, false, [])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, ownPrivate, 256))
}

export type RecordKeys = { consumerToSharer: Uint8Array; sharerToConsumer: Uint8Array }

/** One AES-256-GCM key per direction, bound to the whole handshake through `transcript`. */
export async function deriveRecordKeys(secret: Uint8Array, transcript: Uint8Array): Promise<RecordKeys> {
  const base = await crypto.subtle.importKey('raw', source(secret), 'HKDF', false, ['deriveBits'])
  const derive = async (info: string): Promise<Uint8Array> =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: source(transcript), info: source(utf8(info)) },
        base,
        256,
      ),
    )
  return { consumerToSharer: await derive('c2s'), sharerToConsumer: await derive('s2c') }
}
