import {
  BLANK_SLOT,
  DeviceKeyError,
  fingerprintOf,
  signedMessage,
  type DeviceKey,
  type DeviceKeyProblem,
  type DeviceKeys,
  type KeySlots,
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

export type MemoryKeySlots = KeySlots & {
  /** The keys by slot; a slot that is not here is empty. */
  held: Map<string, DeviceKey>
  now: string
  /** Why the key in a slot cannot be opened. */
  problems: Map<string, DeviceKeyProblem>
  /** While set, the host cannot read the file of all keys, and names none. `key_unreadable`: it is damaged, and can be given up. */
  unread: DeviceKeyProblem | null
}

/** One computer's `KeySlots`, with the host's rules. */
export function memoryKeySlots(): MemoryKeySlots {
  const held = new Map<string, DeviceKey>()
  const problems = new Map<string, DeviceKeyProblem>()
  const named = (slot: string) => {
    if (slots.unread === 'key_unreadable') return { slot: BLANK_SLOT, keyId: null }
    if (slots.unread) throw new DeviceKeyError(slots.unread)
    return { slot, keyId: held.get(slot)?.fingerprint ?? null }
  }
  const opened = (slot: string): DeviceKey | null => {
    const problem = slots.unread ?? problems.get(slot)
    if (problem) throw new DeviceKeyError(problem)
    return held.get(slot) ?? null
  }
  const slots: MemoryKeySlots = {
    held,
    problems,
    unread: null,
    now: BLANK_SLOT,
    inUse: async () => named(slots.now),
    list: async () => (slots.unread ? [named(BLANK_SLOT)] : [...new Set([...held.keys(), slots.now])].map(named)),
    key: async slot => {
      const key = opened(slot)
      return key && { ...key, sign: async (purpose, message) => {
        if (opened(slot)?.fingerprint !== key.fingerprint) throw new DeviceKeyError('key_unavailable')
        return key.sign(purpose, message)
      } }
    },
    async obtain(slot) {
      if (!opened(slot)) held.set(slot, await newDeviceKey())
      return (await slots.key(slot))!
    },
    async use(slot, from) {
      const fresh = held.has(slot) ? null : await newDeviceKey()
      if (slots.unread) throw new DeviceKeyError(slots.unread)
      if (named(slots.now).keyId !== from) return false
      if (fresh && !held.has(slot)) held.set(slot, fresh)
      slots.now = slot
      return true
    },
    async rename(slot, to, keyId) {
      const key = held.get(slot)
      if (key?.fingerprint !== keyId || held.has(to)) return false
      held.delete(slot)
      held.set(to, key)
      if (slots.now === slot) slots.now = to
      return true
    },
    async remove(slot, keyId) {
      if (slots.unread === 'key_unreadable') {
        if (slot !== BLANK_SLOT || keyId !== null) throw new DeviceKeyError('key_unreadable')
        held.clear()
        slots.now = BLANK_SLOT
        slots.unread = null
        return true
      }
      if (named(slot).keyId !== keyId) return false
      held.delete(slot)
      problems.delete(slot)
      return true
    },
  }
  return slots
}
