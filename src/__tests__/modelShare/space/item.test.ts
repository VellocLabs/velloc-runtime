import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { readGrant, readSettings, readTotal, writeGrant, writeSettings, writeTotal, type Grant, type ToldSettings, type Total } from '../../../browser/modelShare/space/bodies'
import { BODY_MAX, ITEM_MAX, KINDS, nextNumber, openItem, signItem, type Item, type ItemHead } from '../../../browser/modelShare/space/item'
import { readMember, writeMember, type MemberRecord } from '../../../browser/modelShare/space/membership'
import { AMOUNT_MAX, LayoutReader, LayoutWriter } from '../../../browser/modelShare/space/layout'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { seeded } from './net'

type Vector = { name: string; bytes: string; item: Omit<Item, 'body' | 'bytes'>; says: unknown }
const { items: VECTORS } = JSON.parse(readFileSync(join(process.cwd(), 'src/browser/modelShare/space/vectors/space-items.json'), 'utf8')) as { items: Vector[] }
const SPACE = 'AAAAAAAAAAAAAAAAAAAAAA'

let key: DeviceKey
let other: DeviceKey
beforeAll(async () => {
  key = await newDeviceKey()
  other = await newDeviceKey()
})
const head = (patch: Partial<ItemHead> = {}): ItemHead =>
  ({ space: SPACE, kind: KINDS.card, peer: null, n: 7, prev: 3, key: '', keep: 0, at: 1_800_000_000_000, body: new Uint8Array([1, 2, 3]), ...patch })

describe('an item', () => {
  it.each(VECTORS)('is read from the bytes of every version alike: $name', async ({ name, bytes, item, says }) => {
    const { body, bytes: read, ...rest } = (await openItem(new Uint8Array(Buffer.from(bytes, 'hex')))) as Item
    expect(rest).toEqual(item)
    expect(Buffer.from(read).toString('hex')).toBe(bytes)
    const [readBody, writeBody] = {
      settings: [readSettings, () => writeSettings(says as ToldSettings)], total: [readTotal, () => writeTotal(says as Total)], grant: [readGrant, () => writeGrant(says as Grant)],
      member: [readMember, () => writeMember(says as MemberRecord)],
    }[name]! as [(body: Uint8Array) => unknown, () => Uint8Array]
    expect(readBody(body)).toEqual(says)
    expect(writeBody()).toEqual(body)
  })

  it('reads as it was signed, for all or for one member, of a kind that is known or not', async () => {
    for (const patch of [{}, { peer: other.fingerprint, key: other.fingerprint }, { kind: 200 }, { body: new Uint8Array(0), prev: 0 }, { keep: 1 }]) {
      const item = await signItem(key, head(patch))
      expect(item).toMatchObject({ ...head(patch), by: key.fingerprint, author: key.publicText })
      expect(await openItem(item.bytes)).toEqual(item)
    }
  })

  it('is no item once any of its bytes is another, or some are missing or too many', async () => {
    const { bytes } = await signItem(key, head({ peer: other.fingerprint }))
    for (let at = 1; at < bytes.length; at += 1) {
      const changed = bytes.slice()
      changed[at]! ^= 1
      expect(await openItem(changed), `byte ${at}`).toBeNull()
    }
    expect(await openItem(new Uint8Array([2, ...bytes.slice(1)]))).toBe('newer')
    expect(await openItem(new Uint8Array([0, ...bytes.slice(1)]))).toBeNull()
    for (const length of [0, 1, 40, bytes.length - 65, bytes.length - 1]) expect(await openItem(bytes.slice(0, length))).toBeNull()
    expect(await openItem(new Uint8Array([...bytes, 0]))).toBeNull()
  })

  it('is none of whoever did not sign it, under another purpose, or with a number that does not grow', async () => {
    const mine = await signItem(key, head())
    const forged = new LayoutWriter().raw(mine.bytes.slice(0, -64)).raw(await other.sign('share-item-v1', mine.bytes.slice(0, -64))).done()
    const mixed = new LayoutWriter().raw(mine.bytes.slice(0, -64)).raw(await key.sign('share-slip-v1' as never, mine.bytes.slice(0, -64))).done()
    expect(await openItem(forged)).toBeNull()
    expect(await openItem(mixed)).toBeNull()
    expect(await openItem((await signItem(key, head({ n: 3, prev: 3 }))).bytes)).toBeNull()
    expect(await openItem((await signItem(key, head({ n: 0, prev: 0 }))).bytes)).toBeNull()
  })

  it('has bounds on what it says', async () => {
    const longest = await signItem(key, head({ peer: other.fingerprint, key: other.fingerprint, body: new Uint8Array(BODY_MAX) }))
    expect(longest.bytes.byteLength).toBe(ITEM_MAX)
    expect(await openItem(longest.bytes)).not.toBeNull()
    await expect(signItem(key, head({ body: new Uint8Array(BODY_MAX + 1) }))).rejects.toThrow(RangeError)
    await expect(signItem(key, head({ key: key.publicText }))).rejects.toThrow(RangeError)
  })

  it('is numbered after the clock, and after the last one where the clock is behind', () => {
    expect(nextNumber(0, 1_800_000_000_999)).toBe(1_800_000_000)
    expect(nextNumber(1_900_000_000, 1_800_000_000_999)).toBe(1_900_000_001)
  })

  it('is never read from bytes at random, nor are its bodies, and nothing is thrown', async () => {
    const random = seeded(11)
    const { bytes } = await signItem(key, head({ peer: other.fingerprint }))
    for (let round = 0; round < 3_000; round += 1) {
      const noise = Uint8Array.from({ length: Math.floor(random() * 400) }, () => Math.floor(random() * 256))
      if (noise.length > 0 && round % 3 === 0) noise[0] = 1
      const changed = bytes.slice(0, Math.floor(random() * bytes.length))
      if (changed.length > 0) changed[Math.floor(random() * changed.length)] = Math.floor(random() * 256)
      for (const some of [noise, changed]) {
        if (round < 300) expect([null, 'newer']).toContain(await openItem(some))
        for (const read of [readSettings, readGrant, readTotal]) expect(() => read(some)).not.toThrow()
      }
    }
  })
})

describe('a layout', () => {
  it('holds numbers up to six bytes and amounts on both sides of zero', () => {
    const bytes = new LayoutWriter().uint(2 ** 48 - 1, 6).amount(-AMOUNT_MAX).amount(AMOUNT_MAX).amount(0).text('é', 1).done()
    const from = new LayoutReader(bytes)
    expect([from.uint(6), from.amount(), from.amount(), from.amount(), from.text(1, 2), from.left, from.bad]).toEqual([2 ** 48 - 1, -AMOUNT_MAX, AMOUNT_MAX, 0, 'é', 0, false])
    for (const value of [-1, 1.5, 256, NaN]) expect(() => new LayoutWriter().uint(value, 1)).toThrow(RangeError)
  })

  it('is bad from the first thing that is not there, and gives zeros after it', () => {
    const from = new LayoutReader(new Uint8Array([5, 1, 2]))
    expect(from.sized(1, 10)).toEqual(new Uint8Array(0))
    expect([from.bad, from.uint(1), from.amount(), from.text(1, 5)]).toEqual([true, 0, 0, ''])
    const wrong = new LayoutReader(new Uint8Array([1, 0xff]))
    expect([wrong.text(1, 5), wrong.bad]).toEqual(['', true])
  })
})

describe('the rules in an item', () => {
  const rules = (): ToldSettings => structuredClone(VECTORS.find(({ name }) => name === 'settings')!.says) as ToldSettings

  it('read as they were written, with and without what may be missing', () => {
    for (const patch of [{}, { kept: null }, { kept: [] }, { name: '' }]) expect(readSettings(writeSettings({ ...rules(), ...patch }))).toEqual({ ...rules(), ...patch })
    const balance = { ...rules().balance, floor: null, start: null }
    expect(readSettings(writeSettings({ ...rules(), balance }))).toEqual({ ...rules(), balance })
  })

  it('are newer when they hold a value or an addition this version has to know and does not', () => {
    const bytes = writeSettings(rules())
    // The eight choices stand after the version of the body and three numbers.
    for (let at = 13; at < 21; at += 1) {
      const changed = bytes.slice()
      changed[at] = 9
      expect(readSettings(changed), `choice ${at - 13}`).toBe('newer')
    }
    expect(readSettings(new Uint8Array([2, ...bytes.slice(1)]))).toBe('newer')
    expect(readSettings(new Uint8Array([...bytes, 1, 1, 0, 0]))).toBe('newer')
    expect(readSettings(new Uint8Array([...bytes, 1, 0, 0, 1, 77]))).toEqual(rules())
  })

  it('are none when they are cut short or out of their bounds', () => {
    const bytes = writeSettings(rules())
    for (let length = 1; length < bytes.length; length += 1) expect(readSettings(bytes.slice(0, length)), `${length}`).toBeNull()
    expect(readSettings(writeSettings({ ...rules(), admins: [] }))).toBeNull()
    expect(readSettings(writeSettings({ ...rules(), version: 0 }))).toBeNull()
    expect(readSettings(writeSettings({ ...rules(), balance: { ...rules().balance, floor: 1 } }))).toBeNull()
  })

  it('leave room behind figures for more of them', () => {
    const { says } = VECTORS.find(({ name }) => name === 'total')!
    expect(readTotal(new Uint8Array([...writeTotal(says as Total), 1, 2, 3]))).toEqual(says)
  })
})
