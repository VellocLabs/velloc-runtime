/**
 * Contract: the messages and key schedule of the model sharing channel's
 * handshake (F-47), as pure functions over bytes. Decoders return null for a
 * message of the wrong type, length or layout; nothing here touches a socket.
 *
 * Security: each transcript hash covers every byte either side said before it,
 * the sealed ones as they read when opened, so a change to the version, mode,
 * id, an ephemeral key, a nonce or either computer's key changes the keys and
 * the proofs. Neither computer's key is readable on the path.
 */
import { concatBytes, source, utf8 } from '../bytes'

export const CHANNEL_LABEL = utf8('velloc-share-channel-v2')
export const CHANNEL_VERSION = 2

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
const TAG_BYTES = 16
const SERVER_HELLO_OPEN_BYTES = 1 + POINT_BYTES + NONCE_BYTES
const SHARER_PROOF_BYTES = POINT_BYTES + SIGNATURE_BYTES
const REDEEM_PROOF_BYTES = POINT_BYTES + MAC_BYTES + SIGNATURE_BYTES

const P256_ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const

export type ClientHello = {
  mode: ChannelMode
  id: Uint8Array
  ephemeralPublic: Uint8Array
  nonce: Uint8Array
}

export type ServerHello = {
  ephemeralPublic: Uint8Array
  nonce: Uint8Array
  /** The part of the message that is not sealed, as the transcript covers it. */
  open: Uint8Array
  sealed: Uint8Array
}

/** What the sharer's sealed part holds. */
export type SharerProof = { publicKey: Uint8Array; signature: Uint8Array }

/** What the consumer's holds; the key and the code's proof only at a redeem. */
export type ConsumerProof =
  | { mode: typeof MODE_CREDENTIAL; signature: Uint8Array }
  | { mode: typeof MODE_REDEEM; publicKey: Uint8Array; codeProof: Uint8Array; signature: Uint8Array }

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
  if (bytes.byteLength !== 4 + idLength + POINT_BYTES + NONCE_BYTES) return null
  const idEnd = 4 + idLength
  const keyEnd = idEnd + POINT_BYTES
  return {
    mode,
    id: bytes.slice(4, idEnd),
    ephemeralPublic: bytes.slice(idEnd, keyEnd),
    nonce: bytes.slice(keyEnd),
  }
}

/** The part of a ServerHello that is not sealed; the sealed part follows it. */
export function encodeServerHelloOpen(ephemeralPublic: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (ephemeralPublic.byteLength !== POINT_BYTES || nonce.byteLength !== NONCE_BYTES) {
    throw new RangeError('hello field length')
  }
  return concatBytes(Uint8Array.of(TYPE_SERVER_HELLO), ephemeralPublic, nonce)
}

export function decodeServerHello(bytes: Uint8Array): ServerHello | null {
  if (bytes.byteLength !== SERVER_HELLO_OPEN_BYTES + SHARER_PROOF_BYTES + TAG_BYTES || bytes[0] !== TYPE_SERVER_HELLO) return null
  return {
    ephemeralPublic: bytes.slice(1, 1 + POINT_BYTES),
    nonce: bytes.slice(1 + POINT_BYTES, SERVER_HELLO_OPEN_BYTES),
    open: bytes.slice(0, SERVER_HELLO_OPEN_BYTES),
    sealed: bytes.slice(SERVER_HELLO_OPEN_BYTES),
  }
}

export const encodeSharerProof = ({ publicKey, signature }: SharerProof): Uint8Array => concatBytes(publicKey, signature)

export function decodeSharerProof(bytes: Uint8Array): SharerProof | null {
  if (bytes.byteLength !== SHARER_PROOF_BYTES) return null
  return { publicKey: bytes.slice(0, POINT_BYTES), signature: bytes.slice(POINT_BYTES) }
}

export const encodeClientFinish = (sealed: Uint8Array): Uint8Array => concatBytes(Uint8Array.of(TYPE_CLIENT_FINISH), sealed)

/** The sealed part of a ClientFinish for `mode`, or null when its type or length is wrong. */
export function decodeClientFinish(bytes: Uint8Array, mode: ChannelMode): Uint8Array | null {
  const proofBytes = mode === MODE_CREDENTIAL ? SIGNATURE_BYTES : REDEEM_PROOF_BYTES
  if (bytes.byteLength !== 1 + proofBytes + TAG_BYTES || bytes[0] !== TYPE_CLIENT_FINISH) return null
  return bytes.slice(1)
}

export const encodeConsumerProof = (proof: ConsumerProof): Uint8Array =>
  proof.mode === MODE_CREDENTIAL ? proof.signature : concatBytes(proof.publicKey, proof.codeProof, proof.signature)

export function decodeConsumerProof(bytes: Uint8Array, mode: ChannelMode): ConsumerProof | null {
  if (mode === MODE_CREDENTIAL) return bytes.byteLength === SIGNATURE_BYTES ? { mode, signature: bytes.slice() } : null
  if (bytes.byteLength !== REDEEM_PROOF_BYTES) return null
  const macEnd = POINT_BYTES + MAC_BYTES
  return { mode, publicKey: bytes.slice(0, POINT_BYTES), codeProof: bytes.slice(POINT_BYTES, macEnd), signature: bytes.slice(macEnd) }
}

/** SHA-256 over the label and the parts given, in order; every part after the hello has a fixed length. */
export async function transcriptHash(...parts: Uint8Array[]): Promise<Uint8Array> {
  return sha256(concatBytes(CHANNEL_LABEL, ...parts))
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

async function codeKey(redeemCode: Uint8Array, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', source(redeemCode), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

export async function proveCode(redeemCode: Uint8Array, hash: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await codeKey(redeemCode, 'sign'), source(hash)))
}

export async function provesCode(redeemCode: Uint8Array, proof: Uint8Array, hash: Uint8Array): Promise<boolean> {
  return crypto.subtle.verify('HMAC', await codeKey(redeemCode, 'verify'), source(proof), source(hash))
}

/** The 32-byte ECDH result. Throws when `peerPublic` is not a point on the curve. */
export async function sharedSecret(ownPrivate: CryptoKey, peerPublic: Uint8Array): Promise<Uint8Array> {
  const peer = await crypto.subtle.importKey('raw', source(peerPublic), P256_ECDH, false, [])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, ownPrivate, 256))
}

/** One AES-256-GCM key per direction. */
export type TwoKeys = { consumerToSharer: Uint8Array; sharerToConsumer: Uint8Array }

async function deriveTwo(secret: Uint8Array, salt: Uint8Array, infoOf: (direction: 'c2s' | 's2c') => Uint8Array): Promise<TwoKeys> {
  const base = await crypto.subtle.importKey('raw', source(secret), 'HKDF', false, ['deriveBits'])
  const derive = async (direction: 'c2s' | 's2c'): Promise<Uint8Array> =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: source(salt), info: source(infoOf(direction)) }, base, 256,
      ),
    )
  return { consumerToSharer: await derive('c2s'), sharerToConsumer: await derive('s2c') }
}

/**
 * The keys of the two sealed handshake parts.
 *
 * Security: they need the sharer's fingerprint, which the invite gave to who
 * may dial. Anyone else who dials the room cannot learn whose it is.
 */
export const deriveHandshakeKeys = (secret: Uint8Array, transcript: Uint8Array, sharerFingerprint: Uint8Array): Promise<TwoKeys> =>
  deriveTwo(secret, transcript, direction => concatBytes(utf8(`hs ${direction}`), sharerFingerprint))

/** The keys of the records, bound to the whole handshake through `transcript`. */
export const deriveRecordKeys = (secret: Uint8Array, transcript: Uint8Array): Promise<TwoKeys> =>
  deriveTwo(secret, transcript, utf8)

/** Security: a key from `deriveHandshakeKeys` seals one message, so its nonce is fixed. */
const SEAL = { name: 'AES-GCM', iv: source(new Uint8Array(12)), additionalData: source(CHANNEL_LABEL) } as const

export async function sealPart(key: Uint8Array, part: Uint8Array): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey('raw', source(key), 'AES-GCM', false, ['encrypt'])
  return new Uint8Array(await crypto.subtle.encrypt(SEAL, imported, source(part)))
}

/** Null when it does not open. */
export async function openPart(key: Uint8Array, sealed: Uint8Array): Promise<Uint8Array | null> {
  const imported = await crypto.subtle.importKey('raw', source(key), 'AES-GCM', false, ['decrypt'])
  return crypto.subtle.decrypt(SEAL, imported, source(sealed)).then(opened => new Uint8Array(opened), () => null)
}
