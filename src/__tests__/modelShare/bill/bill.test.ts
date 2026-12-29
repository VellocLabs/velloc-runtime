import { beforeAll, describe, expect, it } from 'vitest'

import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import {
  NO_TOTAL, addLine, isSignedBy, readSignedBill, readStatement, signBill, type BillLine, type BillParties, type SignedBill,
} from '../../../browser/modelShare/bill/bill'
import { atMost, estimateTokens, expectedInput } from '../../../browser/modelShare/bill/expected'
import { createDeviceKeys, memoryDeviceKeyRecords, type DeviceKey } from '../../../browser/modelShare/consumer/deviceKeys'
import { billed, changeLedger, isSignatureDue, readLedger, statementOf, takeBill, takeSigned, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
import { standingOf } from '../../../browser/modelShare/sharer/people'
import { NOW, credential, freshState, mint, shared } from '../sharer/fixtures'

const PRICE = { input: 1, output: 2, cacheRead: 0.1 }
const CREATED = NOW * 1000
const reply = (input: number, output = 0) => ({ id: mint(16), row: mint(16), parts: [{ price: PRICE, tokens: { input, output, cacheRead: 0, cacheWrite: 0 } }] })
const ledgerOf = (...inputs: number[]): ShareLedger => inputs.reduce<ShareLedger | null>((ledger, input) => billed(ledger, CREATED, reply(input)), null)!
const totalOf = (lines: readonly BillLine[]) => lines.reduce(addLine, NO_TOTAL)

let key: DeviceKey
let parties: BillParties
beforeAll(async () => {
  key = await createDeviceKeys(memoryDeviceKeyRecords()).create()
  parties = { consumer: key.publicText, sharer: base64UrlEncode(new Uint8Array(32).fill(3)) }
})
const signed = (ledger: ShareLedger, upTo = ledger.lines.length): Promise<SignedBill> =>
  signBill(key.privateKey, parties, ledger.created, totalOf(ledger.lines.slice(0, upTo)), NOW)

describe('a signature', () => {
  it('holds for exactly what was signed, by whom, for whom', async () => {
    const bill = await signed(ledgerOf(10, 20))
    expect(await isSignedBy(parties, bill)).toBe(true)
    const others: SignedBill[] = [
      { ...bill, micros: bill.micros + 1 }, { ...bill, seq: 3 }, { ...bill, at: NOW + 1 }, { ...bill, created: CREATED + 1 },
      { ...bill, sharer: mint(32) },
    ]
    for (const other of others) expect(await isSignedBy(parties, other)).toBe(false)
    expect(await isSignedBy({ ...parties, sharer: mint(32) }, bill)).toBe(false)
    const stranger = await createDeviceKeys(memoryDeviceKeyRecords()).create()
    expect(await isSignedBy({ ...parties, consumer: stranger.publicText }, bill)).toBe(false)
  })

  it('made while bills stop nothing does not hold once they do', async () => {
    const total = totalOf(ledgerOf(10).lines)
    for (const enforced of [true, false]) {
      const bill = await signBill(key.privateKey, parties, CREATED, total, NOW, enforced)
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
    for (const patch of [{ seq: 0 }, { micros: -1 }, { micros: 1.5 }, { signature: 'AA' }, { created: 'x' }, { consumer: 'AA' }, { sharer: undefined }]) {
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
    const less = await signBill(key.privateKey, parties, CREATED, { ...totalOf(ledger.lines), micros: 1 }, NOW)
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

describe('what a request is taken for', () => {
  const prose = 'The quick brown fox jumps over the lazy dog, and nobody minds. '.repeat(2_000)

  it('lets the usual count of English and Chinese pass, and twice that not', () => {
    // About four characters to a token in English, one to a token in Chinese.
    for (const [text, tokens] of [[prose, prose.length / 4.4], ['\u8fd9\u662f\u4e00\u53e5\u8bdd'.repeat(5_000), 25_000]] as const) {
      const most = atMost(estimateTokens(text))
      expect(tokens).toBeLessThan(most)
      expect(tokens * 2).toBeGreaterThan(most)
    }
  })

  it('leaves room for pictures and documents without counting their bytes as text', () => {
    const data = 'QUJD'.repeat(10_000)
    const image = expectedInput({ messages: [{ role: 'user', content: [{ type: 'image', image: data, mimeType: 'image/png' }] }] })
    expect(image.estimated).toBeLessThan(100)
    expect(image.most).toBeLessThan(10_000)
    const document = expectedInput({ messages: [{ role: 'user', content: [{ type: 'document', data, mimeType: 'application/pdf' }] }] })
    expect(document.estimated).toBeLessThan(100)
    expect(document.most).toBeGreaterThan(data.length)
  })
})
