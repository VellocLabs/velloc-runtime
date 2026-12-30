/**
 * Contract: the key pair that says which computer this is (F-47), of those the
 * host keeps the one in use. The host makes it, keeps it and signs with it; this
 * module names it, asks for signatures and checks those of other computers. A
 * key that is not in use any more signs nothing. `current` never makes a key,
 * `obtain` makes one only when there is none, and only `renew` puts another in
 * the place of one that cannot be opened here any more. Every call rejects with
 * a `DeviceKeyError` that says why there is no key to use.
 *
 * Security: what is signed begins with the text of its purpose, so a signature
 * made for one use never counts for another. The private half is never here,
 * and there is no key of the page's own to fall back on: without the host's
 * there is none.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import { NativePrimitiveError, createNativePrimitives, isNativePrimitiveUnsupported } from '../bridge/nativePrimitives'
import type { BridgeDeviceKeyName } from '../bridge/protocol/deviceKey'
import type { BrowserHostManifest } from '../bridge/protocol/manifest'
import { base64UrlDecode, base64UrlEncode } from '../modelShare/base64url'
import { concatBytes, source, utf8 } from '../modelShare/bytes'

/** What a signature is for, with the version of the message it is over. */
export type SigningPurpose = 'share-sharer-v2' | 'share-consumer-v2' | 'share-bill-v2' | 'share-bill-trial-v2'

const LABEL_END = Uint8Array.of(0x0a)
const ALGORITHM = 'ES256'
const POINT_BYTES = 65
const SIGNATURE_BYTES = 64

/**
 * `client_outdated`: this client keeps no such key. `key_locked`: the system's
 * key store does not open it now. `key_unreadable`: it cannot be opened on this
 * computer again. `key_unavailable`: nothing is known of it; asking again may help.
 */
export const DEVICE_KEY_PROBLEMS = ['client_outdated', 'key_locked', 'key_unreadable', 'key_unavailable'] as const
export type DeviceKeyProblem = (typeof DEVICE_KEY_PROBLEMS)[number]

export class DeviceKeyError extends Error {
  constructor(readonly code: DeviceKeyProblem) {
    super(`this computer's key: ${code}`)
    this.name = 'DeviceKeyError'
  }
}

export type DeviceKey = {
  /** The uncompressed point, 65 bytes; `publicText` is the same in base64url. */
  publicKey: Uint8Array
  publicText: string
  /** SHA-256 of `publicKey`, base64url. */
  fingerprint: string
  /** `r || s`, 64 bytes. */
  sign(purpose: SigningPurpose, message: Uint8Array): Promise<Uint8Array>
}

export type DeviceKeys = {
  /** The fingerprint of the key in use, also of one that cannot be opened now; null when there is none. */
  inUse(): Promise<string | null>
  /** Null when this computer has none. */
  current(): Promise<DeviceKey | null>
  obtain(): Promise<DeviceKey>
  /** Another key in the place of one that is `key_unreadable`; any other key stays and is answered. */
  renew(): Promise<DeviceKey>
}

/** The bytes a signature for `purpose` is over. */
export const signedMessage = (purpose: SigningPurpose, message: Uint8Array): Uint8Array =>
  concatBytes(utf8(`velloc-${purpose}`), LABEL_END, message)

const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const

/** Whether the computer with this public key signed exactly `message` for `purpose`. */
export async function isSignedWith(
  publicKey: Uint8Array, purpose: SigningPurpose, signature: Uint8Array, message: Uint8Array,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', source(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    return await crypto.subtle.verify(ECDSA, key, source(signature), source(signedMessage(purpose, message)))
  } catch {
    return false
  }
}

export async function fingerprintOf(publicKey: Uint8Array): Promise<string> {
  return base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', source(publicKey))))
}

export type DeviceKeyHost = {
  transport(): BrowserBridgeTransport | null
  manifest(): Pick<BrowserHostManifest, 'capabilities' | 'primitives'> | null
  createRequestId(): string
}

function problemOf(error: unknown): DeviceKeyError {
  if (error instanceof DeviceKeyError) return error
  if (isNativePrimitiveUnsupported(error)) return new DeviceKeyError('client_outdated')
  const code = error instanceof NativePrimitiveError ? error.code : ''
  if (code === 'LOCKED_KEY') return new DeviceKeyError('key_locked')
  return new DeviceKeyError(code === 'UNREADABLE_KEY' ? 'key_unreadable' : 'key_unavailable')
}

/** The key the host of `host()` keeps. Every call asks the host in use at that moment. */
export function hostDeviceKeys(host: () => DeviceKeyHost | null | Promise<DeviceKeyHost | null>): DeviceKeys {
  const reach = async () => {
    const at = await host()
    const transport = at?.transport()
    const manifest = at?.manifest()
    // Without a manifest it is not known yet what the client can do.
    if (!at || !transport || !manifest) throw new DeviceKeyError('key_unavailable')
    return createNativePrimitives({ transport, createRequestId: at.createRequestId, manifest }).deviceKey
  }
  const asked = async <T>(step: (calls: Awaited<ReturnType<typeof reach>>) => Promise<T>): Promise<T> => {
    try {
      return await step(await reach())
    } catch (error) {
      throw problemOf(error)
    }
  }
  /** A key of an algorithm that is not known here cannot be used. */
  const named = async ({ keyId, algorithm, publicKey: publicText }: BridgeDeviceKeyName): Promise<DeviceKey> => {
    const publicKey = algorithm === ALGORITHM ? base64UrlDecode(publicText) : null
    if (publicKey?.byteLength !== POINT_BYTES) throw new DeviceKeyError('key_unavailable')
    return {
      publicKey,
      publicText: base64UrlEncode(publicKey),
      fingerprint: await fingerprintOf(publicKey),
      sign: (purpose, message) => asked(async calls => {
        const signature = base64UrlDecode(await calls.sign(keyId, purpose, base64UrlEncode(message)))
        if (signature?.byteLength !== SIGNATURE_BYTES) throw new DeviceKeyError('key_unavailable')
        return signature
      }),
    }
  }
  const current = (): Promise<DeviceKey | null> => asked(async calls => {
    const found = await calls.get()
    switch (found.state) {
      case 'ready': return named(found)
      case 'none': return null
      case 'locked': throw new DeviceKeyError('key_locked')
      case 'unreadable': throw new DeviceKeyError('key_unreadable')
      default: throw new DeviceKeyError('key_unavailable')
    }
  })
  return {
    inUse: () => asked(async calls => {
      const found = await calls.get()
      if (found.state === 'none') return null
      if (found.keyId !== undefined) return found.keyId
      throw new DeviceKeyError(found.state === 'locked' ? 'key_locked' : 'key_unreadable')
    }),
    current,
    obtain: async () => (await current()) ?? asked(async calls => named(await calls.create())),
    renew: () => asked(async calls => {
      const found = await calls.get()
      if (found.state === 'unreadable') await calls.remove(found.slot, found.keyId)
      return named(await calls.create())
    }),
  }
}
