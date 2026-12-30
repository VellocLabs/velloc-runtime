/**
 * Contract: the key pairs that say which computer this is (F-47, F-48). The
 * host makes them, keeps them in named slots, one slot in use, and signs with
 * them; this module names them, asks for signatures and checks those of other
 * computers. Every call rejects with a `DeviceKeyError` that says why there is
 * no key to use.
 *
 * `DeviceKeys` is the key in use, which signs nothing once it is not in use any
 * more. `current` never makes a key, `obtain` makes one only when there is none,
 * and only `renew` puts another in the place of one that cannot be opened here
 * any more. `KeySlots` is all of them, for the account.
 *
 * Security: what is signed begins with the text of its purpose, so a signature
 * made for one use never counts for another. The private half is never here,
 * and there is no key of the page's own to fall back on: without the host's
 * there is none.
 */
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import { NativePrimitiveError, createNativePrimitives, isNativePrimitiveUnsupported } from '../bridge/nativePrimitives'
import type { BridgeDeviceKeyName, BridgeDeviceKeyState } from '../bridge/protocol/deviceKey'
import type { BrowserHostManifest } from '../bridge/protocol/manifest'
import { base64UrlDecode, base64UrlEncode } from '../modelShare/base64url'
import { concatBytes, source, utf8 } from '../modelShare/bytes'

/** What a signature is for, with the version of the message it is over. */
export type SigningPurpose =
  | 'share-sharer-v2'
  | 'share-consumer-v2'
  | 'share-bill-v2'
  | 'share-bill-trial-v2'
  | 'account-request-v1'

const LABEL_END = Uint8Array.of(0x0a)
const ALGORITHM = 'ES256'
const POINT_BYTES = 65
const SIGNATURE_BYTES = 64

/**
 * `client_outdated`: this client keeps no such key, or cannot read any of those
 * that are here, which a later one may have written. `key_locked`: the system's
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

/** The slot of the key that belongs to no account. */
export const BLANK_SLOT = 'default'

/** `keyId`: the fingerprint of the key in it; null when it is empty, or damaged so that no key can be told. */
export type KeySlot = { slot: string; keyId: string | null }

/**
 * Every key of this computer by its slot. A slot that is not there is an empty one. Rejects while the host cannot
 * read them, unless it says that their file is damaged: the blank slot is all there is then.
 */
export type KeySlots = {
  inUse(): Promise<KeySlot>
  list(): Promise<KeySlot[]>
  /** The key in `slot`, which signs whether it is in use or not; null when there is none. */
  key(slot: string): Promise<DeviceKey | null>
  /** The same, made when there is none. */
  obtain(slot: string): Promise<DeviceKey>
  /**
   * Puts `slot` in use, with a new key when it is empty and one can be made. `from`: the key that was in use. False,
   * and nothing is changed, when that is not so any more.
   */
  use(slot: string, from: string | null): Promise<boolean>
  /** Gives the key `keyId` in `slot` the name `to`. False, and nothing is changed, when it is not there or `to` has a key. */
  rename(slot: string, to: string, keyId: string): Promise<boolean>
  /**
   * Destroys the key `keyId` in `slot` for good; null: a damaged one that cannot be told. A slot in use stays in use.
   * False, and nothing is changed, when another key is there.
   */
  remove(slot: string, keyId: string | null): Promise<boolean>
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

const isUnnamed = (found: BridgeDeviceKeyState): boolean => found.state !== 'none' && !found.keyId

/**
 * Rejects when `slots`, which are all, are what the host answers for a file that it cannot read as a whole, unless it
 * says that no client can, or when a locked key is not told.
 * Security: giving up a key then would give up every one of this computer, which a later client may still open. From a
 * host that gives no reason a damaged key alone in the blank slot looks the same, and is kept too.
 */
function assertRead(slots: BridgeDeviceKeyState[]): void {
  if (slots.some(slot => slot.state === 'locked' && isUnnamed(slot))) throw new DeviceKeyError('key_locked')
  const [only, ...others] = slots
  if (others.length > 0 || only?.slot !== BLANK_SLOT || only.state !== 'unreadable' || !isUnnamed(only)) return
  if (only.problem !== 'key' && only.problem !== 'damagedFile') throw new DeviceKeyError('client_outdated')
}

type HostNow = () => DeviceKeyHost | null | Promise<DeviceKeyHost | null>

/** Every call asks the host in use at that moment. */
function keyCalls(host: HostNow) {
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
  /** What is in `slot`, else in the one in use. Rejects as `assertRead` does. */
  const look = async (calls: Awaited<ReturnType<typeof reach>>, slot?: string): Promise<BridgeDeviceKeyState> => {
    const found = await calls.get(slot)
    if (isUnnamed(found)) assertRead((await calls.list()).slots)
    return found
  }
  /** A key of an algorithm that is not known here cannot be used. */
  const named = async ({ keyId, algorithm, publicKey: publicText }: BridgeDeviceKeyName, slot?: string): Promise<DeviceKey> => {
    const publicKey = algorithm === ALGORITHM ? base64UrlDecode(publicText) : null
    if (publicKey?.byteLength !== POINT_BYTES) throw new DeviceKeyError('key_unavailable')
    return {
      publicKey,
      publicText: base64UrlEncode(publicKey),
      fingerprint: await fingerprintOf(publicKey),
      sign: (purpose, message) => asked(async calls => {
        const signature = base64UrlDecode(await calls.sign(keyId, purpose, base64UrlEncode(message), slot))
        if (signature?.byteLength !== SIGNATURE_BYTES) throw new DeviceKeyError('key_unavailable')
        return signature
      }),
    }
  }
  /** The key in `slot`, else the one in use. */
  const keyIn = (slot?: string): Promise<DeviceKey | null> => asked(async calls => {
    const found = await look(calls, slot)
    switch (found.state) {
      case 'ready': return named(found, slot)
      case 'none': return null
      case 'locked': throw new DeviceKeyError('key_locked')
      case 'unreadable': throw new DeviceKeyError('key_unreadable')
      default: throw new DeviceKeyError('key_unavailable')
    }
  })
  const obtain = async (slot?: string): Promise<DeviceKey> => (await keyIn(slot)) ?? asked(async calls => named(await calls.create(slot), slot))
  return { asked, look, named, keyIn, obtain }
}

/** The key in use of those that the host of `host()` keeps. */
export function hostDeviceKeys(host: HostNow): DeviceKeys {
  const { asked, look, named, keyIn, obtain } = keyCalls(host)
  return {
    inUse: () => asked(async calls => {
      const found = await look(calls)
      if (found.state === 'none') return null
      if (found.keyId) return found.keyId
      throw new DeviceKeyError('key_unreadable')
    }),
    current: () => keyIn(),
    obtain: () => obtain(),
    renew: () => asked(async calls => {
      const found = await look(calls)
      if (found.state === 'unreadable') await calls.remove(found.slot, found.keyId)
      return named(await calls.create())
    }),
  }
}

const CHANGED = new Set(['OTHER_KEY', 'SLOT_TAKEN', 'NO_SLOT', 'NO_KEY'])

/** Every key that the host of `host()` keeps. */
export function hostKeySlots(host: HostNow): KeySlots {
  const { asked, look, keyIn, obtain } = keyCalls(host)
  const slotOf = (found: BridgeDeviceKeyState): KeySlot => ({ slot: found.slot, keyId: ('keyId' in found && found.keyId) || null })
  const unlessChanged = (step: Promise<unknown>): Promise<boolean> => step.then(() => true, (error: unknown) => {
    if (error instanceof NativePrimitiveError && CHANGED.has(error.code)) return false
    throw error
  })
  return {
    inUse: () => asked(async calls => slotOf(await look(calls))),
    list: () => asked(async calls => {
      const { slots } = await calls.list()
      assertRead(slots)
      return slots.map(slotOf)
    }),
    key: keyIn,
    obtain,
    use: (slot, from) => asked(calls => unlessChanged(calls.use(slot, from))),
    rename: (slot, to, keyId) => asked(calls => unlessChanged(calls.rename(slot, to, keyId))),
    remove: (slot, keyId) => asked(calls => unlessChanged(calls.remove(slot, keyId ?? undefined))),
  }
}
