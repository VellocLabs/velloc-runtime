import { describe, expect, it } from 'vitest'

import { NEW_BOOK } from '../../../browser/modelShare/consumer/billBook'
import { createDeviceKeys, indexedDbDeviceKeyRecords, memoryDeviceKeyRecords } from '../../../browser/modelShare/consumer/deviceKeys'
import { SharedProviderStore, readSharedProvider, type SharedProviderRecord } from '../../../browser/modelShare/consumer/sharedProviders'
import { memoryFiles, mint, storedJson } from '../sharer/fixtures'
import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import type { ModelShareOffer } from '../../../browser/modelShare/wire'

const record = (patch: Partial<SharedProviderRecord> = {}): SharedProviderRecord => ({
  id: 'shared.0a1b2c3d4e5f', room: base64UrlEncode(new Uint8Array(32).fill(1)), sharerFingerprint: base64UrlEncode(new Uint8Array(32).fill(2)),
  knock: mint(16), inviteId: mint(16), clientId: mint(16), deviceKeyId: crypto.randomUUID(), credentialId: mint(16), waiting: null,
  sharerName: 'Sam', offer: null, status: 'online', checkedAt: 5, onlineAt: null, usedAt: null, autoRunAccepted: false, direct: true, told: [], tellToForget: false, bills: NEW_BOOK, prices: {}, ...patch,
})

describe('the stored providers', () => {
  it('come back as they were', async () => {
    const files = memoryFiles()
    const store = await SharedProviderStore.open(files)
    const row = record()
    await store.put(row)
    expect((await SharedProviderStore.open(files)).all()).toEqual([row])
  })

  it('drop a record that is not whole and keep the others', async () => {
    const good = record()
    const files = memoryFiles({ version: 1, providers: [good, record({ room: 'x' }), record({ id: 'acme' }), null] })
    expect((await SharedProviderStore.open(files)).all()).toEqual([good])
    expect(files.aside).toBeNull()
  })

  it('keep the agreed prices, and have none of an offer that came before the last invite', () => {
    const [row, other] = [mint(16), mint(16)]
    const rate = { input: 3, output: 5, cacheRead: 0.3 }
    const model = {
      row, displayName: 'Large', contextLength: 100_000, maxOutputTokens: 100, defaultOutputTokens: 100, thinkingTiers: [], defaultThinkingTier: null,
      tools: true, images: false, pdfs: false, providerTools: false, effortCapped: false, billed: { ...rate, input: 9 },
    }
    const offer: ModelShareOffer = {
      sharerName: 'Sam', tier: 'regular', dailyAllowance: 1, usedPercent: 0, resetsAt: 0, sharingEnds: 0, paused: false, awaitingApproval: false, direct: true, models: [model],
    }
    const prices = { [row]: rate, [other]: null }
    expect(readSharedProvider({ ...record({ offer }), prices: { ...prices, x: rate, [mint(16)]: { input: -1 } } })!.prices).toEqual(prices)
    expect(readSharedProvider(record({ offer, prices: {} }))!.prices).toEqual({})
    // Written before they were kept.
    const { prices: _none, ...older } = record({ offer })
    expect(readSharedProvider(older)!.prices).toEqual({ [row]: model.billed })
  })

  it('do not take an agreement to run tools for granted', () => {
    const { autoRunAccepted: _absent, told: _none, tellToForget: _no, direct: _yes, ...older } = record()
    expect(readSharedProvider(older)).toMatchObject({ autoRunAccepted: false, direct: true })
    expect(readSharedProvider({ ...older, direct: false })).toMatchObject({ direct: false })
    expect(readSharedProvider({ ...older, autoRunAccepted: 'yes' })).toMatchObject({ autoRunAccepted: false })
    expect(readSharedProvider({ ...older, autoRunAccepted: true })).toMatchObject({ autoRunAccepted: true })
    expect(readSharedProvider(older)).toMatchObject({ told: [], tellToForget: false })
    expect(readSharedProvider({ ...older, told: ['serial'], tellToForget: 'yes' })).toMatchObject({ told: [], tellToForget: false })
    expect(readSharedProvider({ ...older, told: ['device', 'ip'], tellToForget: true })).toMatchObject({ told: ['device', 'ip'], tellToForget: true })
  })

  it('set a file aside that cannot be read', async () => {
    const files = memoryFiles('{ not json')
    expect((await SharedProviderStore.open(files)).all()).toEqual([])
    expect(files.aside).not.toBeNull()
    // The next start finds a file it can read.
    expect(storedJson(files)).toMatchObject({ providers: [] })
  })

  it('hold either a place or a waiting invite', () => {
    const waiting = { redeemCode: mint(16), useBy: 1_800_000_000, several: false }
    expect(readSharedProvider(record({ credentialId: null, waiting, deviceKeyId: null, status: 'waiting' }))).not.toBeNull()
    expect(readSharedProvider(record({ waiting }))).toBeNull()
    const read = (more: object) => readSharedProvider({
      ...record({ credentialId: null, status: 'waiting' }), waiting: { ...waiting, several: undefined, ...more },
    })?.waiting?.several
    // A file from before it was kept says it by the name.
    expect([read({}), read({ name: 'Ada' }), read({ name: 'Ada', several: false })]).toEqual([false, true, false])
    expect(readSharedProvider(record({ credentialId: null }))).toBeNull()
    expect(readSharedProvider(record({ deviceKeyId: null }))).toBeNull()
  })

  it('stay in effect when saving fails, and are saved with the next change', async () => {
    const files = memoryFiles()
    const store = await SharedProviderStore.open(files)
    files.failing = true
    const row = record()
    await expect(store.put(row)).rejects.toThrow('disk full')
    expect(store.get(row.id)).toEqual(row)
    files.failing = false
    await store.update(row.id, { status: 'offline' })
    expect(storedJson(files)).toMatchObject({ providers: [{ id: row.id, status: 'offline' }] })
  })

  it('do not bring back one that was removed', async () => {
    const store = await SharedProviderStore.open(memoryFiles())
    const row = record()
    await store.put(row)
    await store.remove(row.id)
    await store.update(row.id, { status: 'offline' })
    expect(store.all()).toEqual([])
  })
})

/** As much of IndexedDB as the key records use. */
function fakeIndexedDb(): IDBFactory & { closeAbnormally(): void } {
  const rows = new Map<string, unknown>()
  const request = <T>(result: T, after?: () => void) => {
    const made = { result } as Record<string, unknown> & { result: T }
    queueMicrotask(() => {
      ;(made.onupgradeneeded as (() => void) | undefined)?.()
      ;(made.onsuccess as (() => void) | undefined)?.()
      after?.()
    })
    return made
  }
  const database = {
    closed: false,
    onclose: undefined as (() => void) | undefined,
    createObjectStore: () => undefined,
    transaction: () => {
      if (database.closed) throw new DOMException('closed', 'InvalidStateError')
      const transaction: Record<string, unknown> = {}
      const step = <T>(result: T) => request(result, () => (transaction.oncomplete as () => void)())
      transaction.objectStore = () => ({
        get: (id: string) => step(rows.get(id)),
        put: (value: unknown, id: string) => step(rows.set(id, value) && undefined),
        delete: (id: string) => step(rows.delete(id) && undefined),
      })
      return transaction
    },
  }
  const open = () => {
    database.closed = false
    return request(database)
  }
  /** What the browser does after a disk error. */
  const closeAbnormally = () => {
    database.closed = true
    database.onclose?.()
  }
  return Object.assign({ open } as unknown as IDBFactory, { closeAbnormally })
}

describe('device keys', () => {
  it.each([['memory', memoryDeviceKeyRecords], ['IndexedDB', () => indexedDbDeviceKeyRecords(fakeIndexedDb())]])(
    'in %s are kept, never readable, and gone once removed', async (_where, records) => {
      const keys = createDeviceKeys(records())
      const made = await keys.create()
      expect(made.privateKey.extractable).toBe(false)
      await expect(crypto.subtle.exportKey('jwk', made.privateKey)).rejects.toThrow()
      expect(await keys.get(made.id)).toMatchObject({ id: made.id, publicText: made.publicText })
      await keys.remove(made.id)
      expect(await keys.get(made.id)).toBeNull()
    })

  it('are still there after the browser closed the database', async () => {
    const factory = fakeIndexedDb()
    const keys = createDeviceKeys(indexedDbDeviceKeyRecords(factory))
    const made = await keys.create()
    factory.closeAbnormally()
    expect(await keys.get(made.id)).toMatchObject({ publicText: made.publicText })
  })
})
