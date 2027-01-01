/**
 * Contract: the secrets one member has of one space (F-47): that of each epoch
 * they were given, and the pair new ones are sealed for. `text` is what is kept
 * of it, in the space's own file, and `keyringFrom` reads that again.
 *
 * Security: who has a secret can let themselves in as anybody new; it is never
 * sent but sealed, and never logged. Of old epochs only the last one is kept.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { memberProof, newSealPair, provesMember, publicOf, seal, secretIdOf, unseal, type SealedFor } from './join'

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const

export type Keyring = {
  /** The newest epoch it has the secret of; 0: none. */
  newest(): number
  /** The public key of the pair, base64url. */
  sealTo: string
  add(epoch: number, secret: Uint8Array): void
  /** Whether it has the secret of the epoch that goes by this name. */
  has(epoch: number, secretId: string): Promise<boolean>
  proofOf(epoch: number, member: string): Promise<string | null>
  isProof(epoch: number, member: string, proof: string): Promise<boolean>
  /** The secret of `about.epoch`, sealed for that member's `to`. */
  sealed(to: string, about: SealedFor): Promise<Uint8Array | null>
  /** Whether it was for this member and is the secret that goes by this name, and is known now. */
  open(sealed: Uint8Array, about: SealedFor, secretId: string): Promise<boolean>
  text(): Promise<unknown>
}

export async function newKeyring(): Promise<Keyring> {
  return keyringOf(await newSealPair(), new Map())
}

async function keyringOf(pair: CryptoKeyPair, secrets: Map<number, Uint8Array>): Promise<Keyring> {
  const newest = (): number => Math.max(0, ...secrets.keys())
  const add = (epoch: number, secret: Uint8Array): void => {
    secrets.set(epoch, secret)
    for (const known of Array.from(secrets.keys())) if (known < newest() - 1) secrets.delete(known)
  }
  return {
    newest,
    add,
    has: async (epoch, secretId) => {
      const secret = secrets.get(epoch)
      return secret !== undefined && (await secretIdOf(secret, epoch)) === secretId
    },
    sealTo: await publicOf(pair),
    proofOf: async (epoch, member) => {
      const secret = secrets.get(epoch)
      return secret ? memberProof(secret, epoch, member) : null
    },
    isProof: async (epoch, member, proof) => {
      const secret = secrets.get(epoch)
      return secret !== undefined && provesMember(secret, epoch, member, proof)
    },
    sealed: async (to, about) => {
      const secret = secrets.get(about.epoch)
      return secret ? seal(secret, to, about) : null
    },
    open: async (sealed, about, secretId) => {
      const secret = await unseal(sealed, pair, about)
      if (!secret || (await secretIdOf(secret, about.epoch)) !== secretId) return false
      add(about.epoch, secret)
      return true
    },
    text: async () => ({
      pair: await crypto.subtle.exportKey('jwk', pair.privateKey),
      secrets: Array.from(secrets, ([epoch, secret]) => [epoch, base64UrlEncode(secret)]),
    }),
  }
}

/** Null when `raw` is none. */
export async function keyringFrom(raw: unknown): Promise<Keyring | null> {
  try {
    const { pair, secrets } = raw as { pair: JsonWebKey; secrets: unknown }
    const { kty, crv, x, y, d } = pair
    const privateKey = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, ECDH, true, ['deriveBits'])
    const publicKey = await crypto.subtle.importKey('jwk', { kty, crv, x, y }, ECDH, true, [])
    const read = (secrets as [unknown, unknown][]).map(([epoch, text]): [number, Uint8Array] => {
      const secret = typeof text === 'string' ? base64UrlDecode(text) : null
      if (!Number.isInteger(epoch) || (epoch as number) < 1 || secret?.byteLength !== 32) throw new Error('not a secret')
      return [epoch as number, secret]
    })
    return await keyringOf({ privateKey, publicKey }, new Map(read))
  } catch {
    return null
  }
}
