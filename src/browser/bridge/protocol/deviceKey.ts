/**
 * The `deviceKey` capability — the one key pair that says which computer this
 * is, kept and used by the host (F-47). Call it only where the manifest's
 * `capabilities` list `deviceKey`. Bytes are base64url without padding.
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

export type BridgeDeviceKeyState =
  | { state: 'none' }
  | ({ state: 'ready' } & BridgeDeviceKey)
  /** `locked`: the system's key store does not open it now. `unreadable`: it never will here. */
  | ({ state: 'locked' | 'unreadable' } & Partial<BridgeDeviceKeyName>)

export type DeviceKeyBridgeActionMap = {
  /** Never makes a key. */
  get: { payload: Record<string, never>; result: BridgeDeviceKeyState }
  /** The key that is there, else a new one. */
  create: { payload: Record<string, never>; result: BridgeDeviceKey }
  /**
   * Signs `velloc-<purpose>`, one byte 0x0A and `message`. A purpose is words
   * joined by hyphens that end in a version. `OTHER_KEY` when another key than
   * the named one is there.
   */
  sign: {
    payload: { keyId: string; purpose: string; message: string }
    result: { signature: string; algorithm: string; keyId: string }
  }
  /** Destroys the named key and makes another. `keyId` is left out only for an unreadable key that names none. */
  replace: { payload: { keyId?: string }; result: BridgeDeviceKey }
}
