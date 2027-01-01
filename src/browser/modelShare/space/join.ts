/**
 * Contract: how the members of a space prove that they belong to it (F-47).
 * A space has a secret for each of its epochs, 32 bytes; where people join by
 * a password, the first comes of it. Of the secret come the code that opens
 * one member's door, and the proof a member gives with their record. A new
 * secret goes to each member who stays, sealed for them alone.
 *
 * Security: a password is stretched, so that each guess costs; the code of one
 * door is of no use at another, and a proof names its member. A sealed secret
 * is for one member, space and epoch, and says nothing of who sent it: the
 * item it comes in is signed. Everything here throws rather than give a weak
 * answer.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { concatBytes, source, utf8 } from '../bytes'

const SECRET_BYTES = 32
const PASSWORD_ROUNDS = 600_000
const POINT_BYTES = 65
export const SEALED_BYTES = POINT_BYTES + SECRET_BYTES + 16
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const

export const newSecret = (): Uint8Array => crypto.getRandomValues(new Uint8Array(SECRET_BYTES))

/** Two ways of typing the same characters give the same secret. */
export async function secretOfPassword(password: string, space: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', source(utf8(password.normalize('NFKC'))), 'PBKDF2', false, ['deriveBits'])
  const salt = concatBytes(utf8('velloc-space-v1'), base64UrlDecode(space)!)
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: source(salt), iterations: PASSWORD_ROUNDS }, key, SECRET_BYTES * 8))
}

const epochBytes = (epoch: number): Uint8Array => Uint8Array.of(epoch >>> 24, epoch >>> 16, epoch >>> 8, epoch)
/** `of` names what the bytes are for. */
async function derived(secret: Uint8Array, epoch: number, of: readonly Uint8Array[], bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', source(secret), 'HKDF', false, ['deriveBits'])
  const info = source(concatBytes(...of))
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: source(epochBytes(epoch)), info }, key, bytes * 8))
}

/** Names a secret without giving it away, 8 bytes, base64url. */
export const secretIdOf = async (secret: Uint8Array, epoch: number): Promise<string> => base64UrlEncode(await derived(secret, epoch, [utf8('id')], 8))

/** What opens the door of the member with this fingerprint, as the code of an invite does; 16 bytes, base64url. */
export const doorCode = async (secret: Uint8Array, epoch: number, sharer: string): Promise<string> =>
  base64UrlEncode(await derived(secret, epoch, [utf8('redeem'), base64UrlDecode(sharer)!], 16))

const proofKey = async (secret: Uint8Array, epoch: number): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', source(await derived(secret, epoch, [utf8('member')], 32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

/** What only somebody who knows the secret can say of the member with this fingerprint; 32 bytes, base64url. */
export const memberProof = async (secret: Uint8Array, epoch: number, member: string): Promise<string> =>
  base64UrlEncode(new Uint8Array(await crypto.subtle.sign('HMAC', await proofKey(secret, epoch), source(base64UrlDecode(member)!))))

export const provesMember = async (secret: Uint8Array, epoch: number, member: string, proof: string): Promise<boolean> =>
  crypto.subtle.verify('HMAC', await proofKey(secret, epoch), source(base64UrlDecode(proof)!), source(base64UrlDecode(member)!))

// ---- a new secret for who stays ------------------------------------------------

/** A member's own pair that new secrets are sealed for. It can be exported, to be kept with the space. */
export const newSealPair = (): Promise<CryptoKeyPair> => crypto.subtle.generateKey(ECDH, true, ['deriveBits'])
export const publicOf = async (pair: CryptoKeyPair): Promise<string> => base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))

export type SealedFor = { space: string; epoch: number; member: string }

async function sealKey(own: CryptoKey, other: Uint8Array, ephemeral: Uint8Array, { space, epoch, member }: SealedFor, use: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const theirs = await crypto.subtle.importKey('raw', source(other), ECDH, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, own, 256))
  const key = await derived(shared, epoch, [utf8('space-secret'), base64UrlDecode(space)!, base64UrlDecode(member)!, ephemeral], 32)
  return crypto.subtle.importKey('raw', source(key), 'AES-GCM', false, [use])
}
/** Each key seals once: the pair it comes of is made for it. */
const ONCE = new Uint8Array(12)

/** `to`: the public key of the member's pair, base64url. */
export async function seal(secret: Uint8Array, to: string, about: SealedFor): Promise<Uint8Array> {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveBits'])
  const ephemeral = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const key = await sealKey(pair.privateKey, base64UrlDecode(to)!, ephemeral, about, 'encrypt')
  return concatBytes(ephemeral, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: source(ONCE) }, key, source(secret))))
}

/** Null when it was not sealed for this member, space and epoch. */
export async function unseal(sealed: Uint8Array, pair: CryptoKeyPair, about: SealedFor): Promise<Uint8Array | null> {
  if (sealed.byteLength !== SEALED_BYTES) return null
  const ephemeral = sealed.slice(0, POINT_BYTES)
  try {
    const key = await sealKey(pair.privateKey, ephemeral, ephemeral, about, 'decrypt')
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: source(ONCE) }, key, source(sealed.slice(POINT_BYTES))))
  } catch {
    return null
  }
}

// ---- guesses at a door ---------------------------------------------------------

/** Wrong codes in a row at one door, and until when it opens to nobody, epoch ms. */
export type DoorTrials = { wrong: number; shutUntil: number }
export const NO_TRIALS: DoorTrials = { wrong: 0, shutUntil: 0 }
const WRONG_FREE = 5
const SHUT_FIRST_MS = 60_000
const SHUT_MOST_MS = 24 * 3600_000

export const isShut = ({ shutUntil }: DoorTrials, nowMs: number): boolean => nowMs < shutUntil
/** After every fifth wrong one in a row it stays shut, a minute at first and then twice as long each time. */
export function afterWrong({ wrong }: DoorTrials, nowMs: number): DoorTrials {
  const now = wrong + 1
  if (now % WRONG_FREE !== 0) return { wrong: now, shutUntil: 0 }
  return { wrong: now, shutUntil: nowMs + Math.min(SHUT_MOST_MS, SHUT_FIRST_MS * 2 ** Math.min(20, now / WRONG_FREE - 1)) }
}
