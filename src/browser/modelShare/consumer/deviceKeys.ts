/**
 * Contract: the keys this device proves itself to a sharer with (F-47), one
 * per redeemed place, under a random id the shared provider's record holds.
 *
 * Security: the private half is made non-extractable and is only ever handed
 * out as a `CryptoKey`. It is kept in this realm's IndexedDB, not in the
 * operating system's key store: code in this realm can use it, and nothing
 * can read it out.
 */
import { base64UrlEncode } from '../base64url'

export interface DeviceKeyRecords {
  get(id: string): Promise<unknown>
  put(id: string, value: unknown): Promise<void>
  remove(id: string): Promise<void>
}

export type DeviceKey = { id: string; privateKey: CryptoKey; /** The raw public key, base64url. */ publicText: string }

export type DeviceKeys = {
  create(): Promise<DeviceKey>
  /** Null when there is none under `id`. Rejects when that cannot be told. */
  get(id: string): Promise<DeviceKey | null>
  remove(id: string): Promise<void>
}

function isKeyPair(value: unknown): value is CryptoKeyPair {
  const pair = value as Partial<CryptoKeyPair> | null | undefined
  return !!pair?.privateKey && !!pair.publicKey
}

async function keyOf(id: string, pair: CryptoKeyPair): Promise<DeviceKey> {
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  return { id, privateKey: pair.privateKey, publicText: base64UrlEncode(new Uint8Array(raw)) }
}

export function createDeviceKeys(records: DeviceKeyRecords): DeviceKeys {
  return {
    async create() {
      const id = crypto.randomUUID()
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
      await records.put(id, pair)
      return keyOf(id, pair)
    },
    async get(id) {
      const pair = await records.get(id)
      return isKeyPair(pair) ? keyOf(id, pair) : null
    },
    remove: id => records.remove(id),
  }
}

export function memoryDeviceKeyRecords(): DeviceKeyRecords {
  const records = new Map<string, unknown>()
  return {
    get: async id => records.get(id),
    put: async (id, value) => void records.set(id, value),
    remove: async id => void records.delete(id),
  }
}

const DATABASE = 'velloc-shared-model-keys'
const STORE = 'keys'

export function indexedDbDeviceKeyRecords(factory: IDBFactory): DeviceKeyRecords {
  let database: Promise<IDBDatabase> | undefined
  const open = (): Promise<IDBDatabase> => {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, 1)
      request.onupgradeneeded = () => void request.result.createObjectStore(STORE)
      request.onsuccess = () => {
        // The browser closed it by itself: the next use opens it again.
        request.result.onclose = () => (database = undefined)
        resolve(request.result)
      }
      request.onerror = () => reject(request.error ?? new Error('IndexedDB could not be opened'))
    })
    database.catch(() => (database = undefined))
    return database
  }
  /** Settles when the transaction does: a write that was rolled back was never made. */
  const run = async (mode: IDBTransactionMode, step: (store: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const transaction = (await open()).transaction(STORE, mode)
    return new Promise((resolve, reject) => {
      const request = step(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('an IndexedDB transaction was aborted'))
    })
  }
  return {
    get: id => run('readonly', store => store.get(id)),
    put: async (id, value) => void (await run('readwrite', store => store.put(value, id))),
    remove: async id => void (await run('readwrite', store => store.delete(id))),
  }
}
