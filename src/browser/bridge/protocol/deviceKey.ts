/**
 * Contract: the `deviceKey` capability, the key pairs that say which computer this is,
 * kept and used by the host in named slots, one slot in use (P-3). Call it only
 * where the manifest's `capabilities` list `deviceKey`. Bytes are base64url
 * without padding.
 *
 * Security: whoever can call `sign` is this computer. The host serves it on
 * the runtime's port only, and no route of the hub or of a session leads here.
 */

/**
 * `keyId`: SHA-256 of the public key's bytes. `algorithm`: `ES256`, which is
 * ECDSA on P-256 with SHA-256, a 65-byte point and signatures of `r || s`, or
 * one of a later host.
 */
export type BridgeDeviceKeyName = { keyId: string; algorithm: string; publicKey: string }

/** `protection`: `system`, `none`, or a value of a later host. */
export type BridgeDeviceKey = BridgeDeviceKeyName & { protection: string }

/** A slot's name: 1 to 64 characters of `A-Z a-z 0-9 _ -`. `default` is in use when none was ever chosen. */
type InSlot = { slot: string; inUse: boolean }

/** Also for a slot that is not there, which is `none`. */
export type BridgeDeviceKeyState = InSlot & (
  | { state: 'none' }
  | ({ state: 'ready' } & BridgeDeviceKey)
  /** `locked`: the system's key store does not open it now. `unreadable`: it never will here. */
  | ({ state: 'locked' } & Partial<BridgeDeviceKeyName>)
  /**
   * `problem`: this key alone, the whole file, which no client can read, or the whole file, which a later client can. Left
   * out by a host that cannot tell or does not say it; there may be others.
   */
  | ({ state: 'unreadable'; problem?: 'key' | 'damagedFile' | 'laterFile' } & Partial<BridgeDeviceKeyName>)
)

/** Every failure leaves the keys as they were. A `slot` that is left out is the one in use. */
export type DeviceKeyBridgeActionMap = {
  /** Never makes a key. */
  get: { payload: { slot?: string }; result: BridgeDeviceKeyState }
  /** Every slot by name, the one in use also when it is empty. */
  list: { payload: Record<string, never>; result: { inUse: string; slots: BridgeDeviceKeyState[] } }
  /** The key that is in the slot, else a new one. */
  create: { payload: { slot?: string }; result: InSlot & { state: 'ready' } & BridgeDeviceKey }
  /**
   * Puts `slot` in use, with a new key when it is empty; `none` when no key can be made now. `keyId` is the key in use
   * before, null when there is none or when the host cannot tell it; another one is `OTHER_KEY`.
   */
  use: { payload: { slot: string; keyId: string | null }; result: BridgeDeviceKeyState }
  /** Gives the key in `slot` the slot name `to`, which is in use from then on if `slot` was. `SLOT_TAKEN` when `to` holds a key. */
  rename: { payload: { slot: string; to: string; keyId: string }; result: BridgeDeviceKeyState }
  /** Destroys the named key for good. `keyId` is left out only for an unreadable key that names none. */
  remove: { payload: { slot: string; keyId?: string }; result: Record<string, never> }
  /**
   * Signs `velloc-<purpose>`, one byte 0x0A and `message`. A purpose is words
   * joined by hyphens that end in a version. `OTHER_KEY` when another key than
   * the named one is in the slot.
   */
  sign: {
    payload: { keyId: string; purpose: string; message: string; slot?: string }
    result: { signature: string; algorithm: string; keyId: string }
  }
  /**
   * Host-pushed event, not a request: another slot is in use, or the one in use has another name or key. Every
   * runtime of every profile gets it, the one that asked for the change after its answer. No `keyId`: the slot is empty.
   */
  onChanged: { payload: { slot: string; keyId?: string }; result: never }
}
