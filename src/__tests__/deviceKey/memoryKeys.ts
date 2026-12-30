import {
  DeviceKeyError,
  fingerprintOf,
  signedMessage,
  type DeviceKey,
  type DeviceKeyProblem,
  type DeviceKeys,
} from '../../browser/deviceKey/deviceKey'
import { source } from '../../browser/modelShare/bytes'
import { base64UrlEncode } from '../../browser/modelShare/base64url'

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const

/** A computer's key as the host's calls give it, held in memory. */
export async function newDeviceKey(pair?: CryptoKeyPair): Promise<DeviceKey> {
  const { privateKey, publicKey } = pair ?? (await crypto.subtle.generateKey(ECDSA, false, ['sign', 'verify']))
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))
  return {
    publicKey: raw,
    publicText: base64UrlEncode(raw),
    fingerprint: await fingerprintOf(raw),
    sign: async (purpose, message) =>
      new Uint8Array(await crypto.subtle.sign(ECDSA, privateKey, source(signedMessage(purpose, message)))),
  }
}

export type MemoryDeviceKeys = DeviceKeys & {
  /** The key now; null: none yet. */
  key: DeviceKey | null
  /** While set, the key cannot be used for this reason. */
  problem: DeviceKeyProblem | null
}

/** One computer's `DeviceKeys`. */
export function memoryDeviceKeys(key: DeviceKey | null = null): MemoryDeviceKeys {
  const keys: MemoryDeviceKeys = {
    key,
    problem: null,
    async inUse() {
      const { problem, key: now } = keys
      if (problem && (!now || problem === 'client_outdated' || problem === 'key_unavailable')) throw new DeviceKeyError(problem)
      return now?.fingerprint ?? null
    },
    async current() {
      if (keys.problem) throw new DeviceKeyError(keys.problem)
      return keys.key
    },
    obtain: async () => (await keys.current()) ?? (keys.key = await newDeviceKey()),
    async renew() {
      if (keys.problem === 'key_unreadable') {
        keys.problem = null
        keys.key = null
      }
      return keys.obtain()
    },
  }
  return keys
}
