import { beforeAll, describe, expect, it } from 'vitest'

import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import {
  NO_TOTAL, addLine, isSignedBy, readSignedBill, readStatement, signBill, type BillLine, type BillParties, type SignedBill,
} from '../../../browser/modelShare/bill/bill'
import { mostInput } from '../../../browser/modelShare/bill/expected'
import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { billed, changeLedger, isSignatureDue, readLedger, statementOf, takeBill, takeSigned, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
import { standingOf } from '../../../browser/modelShare/sharer/people'
import { newDeviceKey } from '../../deviceKey/memoryKeys'
import { NOW, credential, freshState, mint, shared } from '../sharer/fixtures'

const PRICE = { input: 1, output: 2, cacheRead: 0.1 }
const CREATED = NOW * 1000
const reply = (input: number, output = 0) => ({ id: mint(16), row: mint(16), parts: [{ price: PRICE, tokens: { input, output, cacheRead: 0, cacheWrite: 0 } }] })
const ledgerOf = (...inputs: number[]): ShareLedger => inputs.reduce<ShareLedger | null>((ledger, input) => billed(ledger, CREATED, reply(input)), null)!
const totalOf = (lines: readonly BillLine[]) => lines.reduce(addLine, NO_TOTAL)

let key: DeviceKey
let parties: BillParties
beforeAll(async () => {
  key = await newDeviceKey()
  parties = { consumer: key.publicText, sharer: base64UrlEncode(new Uint8Array(32).fill(3)), place: mint(16) }
})
const signed = (ledger: ShareLedger, upTo = ledger.lines.length): Promise<SignedBill> =>
  signBill(key, parties, ledger.created, totalOf(ledger.lines.slice(0, upTo)), NOW)

describe('a signature', () => {
  it('holds for exactly what was signed, by whom, for whom', async () => {
    const bill = await signed(ledgerOf(10, 20))
    expect(await isSignedBy(parties, bill)).toBe(true)
    const others: SignedBill[] = [
      { ...bill, micros: bill.micros + 1 }, { ...bill, seq: 3 }, { ...bill, at: NOW + 1 }, { ...bill, created: CREATED + 1 },
      { ...bill, sharer: mint(32) }, { ...bill, place: mint(16) },
    ]
    for (const other of others) expect(await isSignedBy(parties, other)).toBe(false)
    expect(await isSignedBy({ ...parties, sharer: mint(32) }, bill)).toBe(false)
    // The same two at another place.
    expect(await isSignedBy({ ...parties, place: mint(16) }, bill)).toBe(false)
    const stranger = await newDeviceKey()
    expect(await isSignedBy({ ...parties, consumer: stranger.publicText }, bill)).toBe(false)
  })

  it('is over the kind, both keys, the place, room for a ticket and the figures, 162 bytes in all', async () => {
    let message = new Uint8Array(0)
    let purpose = ''
    const sign: DeviceKey['sign'] = async (as, over) => {
      ;[purpose, message] = [as, over.slice()]
      return new Uint8Array(64)
    }
    await signBill({ sign }, parties, CREATED, { seq: 2, micros: 3 }, NOW, true)
    expect([purpose, message.byteLength, message[0]]).toEqual(['share-bill-v2', 162, 0])
    const part = (from: number, to: number): string => base64UrlEncode(message.slice(from, to))
    expect([part(1, 66), part(66, 98), part(98, 114)]).toEqual([parties.consumer, parties.sharer, parties.place])
    expect(message.slice(114, 130)).toEqual(new Uint8Array(16))
    const view = new DataView(message.buffer)
    expect([130, 138, 146, 154].map(at => Number(view.getBigUint64(at)))).toEqual([CREATED, 2, 3, NOW])
  })

  it('made while bills stop nothing does not hold once they do', async () => {
    const total = totalOf(ledgerOf(10).lines)
    for (const enforced of [true, false]) {
      const bill = await signBill(key, parties, CREATED, total, NOW, enforced)
      expect(await isSignedBy(parties, bill, enforced)).toBe(true)
      expect(await isSignedBy(parties, bill, !enforced)).toBe(false)
    }
  })

  it('is over no figure that later lines could not be added to', async () => {
    const bill = await signed(ledgerOf(10))
    expect(readSignedBill({ ...bill, seq: 2 ** 40, micros: 2 ** 50 })).not.toBeNull()
    for (const patch of [{ seq: 2 ** 40 + 1 }, { micros: 2 ** 50 + 1 }]) expect(readSignedBill({ ...bill, ...patch })).toBeNull()
  })

  it('survives the wire, and what breaks the format is none', async () => {
    const bill = await signed(ledgerOf(10))
    const sent = JSON.parse(JSON.stringify(bill)) as SignedBill
    expect(readSignedBill({ ...sent, note: 'x' })).toEqual(bill)
    for (const patch of [{ seq: 0 }, { micros: -1 }, { micros: 1.5 }, { signature: 'AA' }, { created: 'x' }, { consumer: 'AA' }, { sharer: undefined }, { place: 'AA' }]) {
      expect(readSignedBill({ ...sent, ...patch })).toBeNull()
    }
  })
})

describe('a statement', () => {
  it('has lines that follow what was signed', async () => {
    const ledger = takeSigned(ledgerOf(1, 2, 3), await signed(ledgerOf(1, 2, 3), 1))
    const other = await signed(ledgerOf(7))
    const statement = statementOf(ledgerOf(1, 2))!
    expect(readStatement(JSON.parse(JSON.stringify(statement)))).toEqual(statement)
    expect(readStatement(JSON.parse(JSON.stringify(statementOf(ledger))))).toEqual(statementOf(ledger))
    expect(readStatement({ ...statement, lines: statement.lines.slice(1) })).toBeNull()
    expect(readStatement({ ...statement, signed: { ...other, created: CREATED + 1 } })).toBeNull()
  })
})

describe('what the sharer keeps', () => {
  it('drops the lines a signature covers and keeps the later ones', async () => {
    const ledger = ledgerOf(10, 20, 30)
    const after = takeSigned(ledger, await signed(ledger, 2))!
    expect(after.signed?.seq).toBe(2)
    expect(after.lines.map(({ seq }) => seq)).toEqual([3])
    // The same again, or an older one, changes nothing.
    expect(takeSigned(after, await signed(ledger, 2))).toBe(after)
    expect(takeSigned(after, await signed(ledger, 1))).toBe(after)
    expect(billed(after, 1, reply(5))!.lines.map(({ seq }) => seq)).toEqual([3, 4])
  })

  it('does not take other figures or another ledger', async () => {
    const ledger = ledgerOf(10, 20)
    const less = await signBill(key, parties, CREATED, { ...totalOf(ledger.lines), micros: 1 }, NOW)
    expect(takeSigned(ledger, less)).toBe(ledger)
    expect(takeSigned(ledger, { ...(await signed(ledger)), created: CREATED + 1 })).toBe(ledger)
  })

  it('goes on from what was signed when its record is older, never for less than what is open, and has none when it is lost', async () => {
    const bill = await signed(ledgerOf(10, 20, 30))
    expect(takeSigned(null, bill)).toBeNull()
    expect(takeSigned(ledgerOf(10), bill)).toEqual({ created: CREATED, signed: bill, lines: [] })
    const owed = ledgerOf(10_000)
    expect(takeSigned(owed, bill)).toBe(owed)
  })

  it('wants a signature once more than a twentieth of the day is open, or too many replies are', () => {
    // A dollar a day: five cents.
    expect(isSignatureDue(null, 10_000)).toBe(false)
    expect(isSignatureDue(ledgerOf(50_000), 10_000)).toBe(false)
    expect(isSignatureDue(ledgerOf(50_000, 1), 10_000)).toBe(true)
    expect(isSignatureDue(ledgerOf(...Array<number>(100).fill(1)), 10_000)).toBe(true)
  })

  it('has no line for a reply that used nothing', () => {
    expect(billed(null, CREATED, reply(0))).toBeNull()
  })

  it('comes back from disk as it was, and not at all when it is not whole', async () => {
    const ledger = takeSigned(ledgerOf(1, 2), await signed(ledgerOf(1, 2), 1))
    const stored = JSON.parse(JSON.stringify(ledger)) as ShareLedger
    expect(readLedger(stored)).toEqual(ledger)
    // What was signed is worth keeping without the lines after it.
    const broken = [{ ...stored.lines[0], seq: 5 }]
    expect(readLedger({ ...stored, lines: broken })).toEqual({ ...ledger, lines: [] })
    expect(readLedger({ ...stored, signed: null, lines: broken })).toBeNull()
    expect(readLedger(undefined)).toBeNull()
  })

  it('says that a bill the person signed is not here, and leaves the others alone', async () => {
    const { state, value } = shared(await freshState())
    const [ada, bob] = [credential(value.id), credential(value.id, { ledger: ledgerOf(10) })]
    const both = { ...state, credentials: [ada, bob] }
    const bill = await signed(ledgerOf(10))
    expect(takeBill(both, ada.id, bill).credentials).toEqual([{ ...ada, billLost: true }, bob])
    expect(takeBill(both, bob.id, bill).credentials[1]).toMatchObject({ billLost: false })
    expect(standingOf(takeBill(both, ada.id, bill), { ...ada, billLost: true }, NOW)).toBe('paused')
  })

  it('is one person\u2019s alone', async () => {
    const { state, value } = shared(await freshState())
    const [ada, bob] = [credential(value.id), credential(value.id)]
    const next = changeLedger({ ...state, credentials: [ada, bob] }, bob.id, () => ledgerOf(1))
    expect(next.credentials.map(({ ledger }) => ledger?.lines.length ?? 0)).toEqual([0, 1])
  })
})

describe('the most a request can have been', () => {
  const ask = (content: unknown) => mostInput({ messages: [{ role: 'user', content }] })

  it('is over the count of any model, also where a token is a single character or byte', () => {
    for (const text of ['The quick brown fox. ', '\u8fd9\u662f\u4e00\u53e5\u8bdd', '{"a":[1,2]}', '\u{1f600}']) {
      const long = text.repeat(5_000)
      expect(ask(long)).toBeGreaterThan(new TextEncoder().encode(long).length)
    }
  })

  it('is no more than what was sent and what a provider may add', () => {
    expect(ask('x'.repeat(100_000))).toBeLessThan(111_000)
  })

  it('has no use for the size of a document, whose pages may be read as pictures', () => {
    expect(ask([{ type: 'document', data: 'QUJD', mimeType: 'application/pdf' }])).toBeGreaterThan(2_000_000)
  })

  it('has room for a small picture', () => {
    expect(ask([{ type: 'image', image: 'QUJD', mimeType: 'image/png' }]) - ask([{ type: 'text', text: '' }])).toBeGreaterThan(7_900)
  })
})
