import { beforeAll, describe, expect, it } from 'vitest'

import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import {
  NO_TOTALS, addLine, isSignedBy, readSignedBill, readStatement, signBill, type BillLine, type BillParties, type SignedBill,
} from '../../../browser/modelShare/bill/bill'
import { atMost, estimateTokens, expectedInput } from '../../../browser/modelShare/bill/expected'
import { costMicros } from '../../../browser/modelShare/bill/price'
import { createDeviceKeys, memoryDeviceKeyRecords, type DeviceKey } from '../../../browser/modelShare/consumer/deviceKeys'
import { billed, changeLedger, isSignatureDue, readLedger, statementOf, takeSigned, type ShareLedger } from '../../../browser/modelShare/sharer/ledger'
import { NOW, credential, freshState, mint, shared } from '../sharer/fixtures'

const PRICE = { input: 1, output: 2, cacheRead: 0.1 }
const LEDGER = mint(16)
const ROWS = [mint(16), mint(16)]
const reply = (input: number, output = 0, row = ROWS[0]!) => ({ id: mint(16), row, parts: [{ price: PRICE, tokens: { input, output, cacheRead: 0, cacheWrite: 0 } }] })
const ledgerOf = (...inputs: number[]): ShareLedger => inputs.reduce<ShareLedger | null>((ledger, input) => billed(ledger, LEDGER, reply(input)), null)!
const totalsOf = (lines: readonly BillLine[]) => lines.reduce(addLine, NO_TOTALS)

let key: DeviceKey
let parties: BillParties
beforeAll(async () => {
  key = await createDeviceKeys(memoryDeviceKeyRecords()).create()
  parties = { consumer: key.publicText, sharer: base64UrlEncode(new Uint8Array(32).fill(3)) }
})
const signed = (ledger: ShareLedger, upTo = ledger.lines.length): Promise<SignedBill> =>
  signBill(key.privateKey, parties, ledger.id, totalsOf(ledger.lines.slice(0, upTo)), NOW)

describe('the totals', () => {
  it('add up replies of every model, whatever order the models came in', () => {
    const lines = [reply(10, 1, ROWS[1]), reply(20, 2, ROWS[0]), reply(5, 0, ROWS[1])]
      .map((one, at) => ({ ...one, seq: at + 1, micros: costMicros(PRICE, one.parts[0]!.tokens) }))
    expect(totalsOf(lines)).toEqual({
      seq: 3, micros: 41,
      models: [{ row: ROWS[0], input: 20, output: 2, cacheRead: 0, cacheWrite: 0 }, { row: ROWS[1], input: 15, output: 1, cacheRead: 0, cacheWrite: 0 }],
    })
  })
})

describe('a signature', () => {
  it('holds for exactly what was signed, by whom, for whom', async () => {
    const bill = await signed(ledgerOf(10, 20))
    expect(await isSignedBy(parties, bill)).toBe(true)
    const [model] = bill.models
    const others: SignedBill[] = [
      { ...bill, micros: bill.micros + 1 }, { ...bill, seq: 3 }, { ...bill, at: NOW + 1 }, { ...bill, ledger: mint(16) },
      { ...bill, models: [{ ...model!, output: 1 }] }, { ...bill, models: [] },
    ]
    for (const other of others) expect(await isSignedBy(parties, other)).toBe(false)
    expect(await isSignedBy({ ...parties, sharer: mint(32) }, bill)).toBe(false)
    const stranger = await createDeviceKeys(memoryDeviceKeyRecords()).create()
    expect(await isSignedBy({ ...parties, consumer: stranger.publicText }, bill)).toBe(false)
  })

  it('survives the wire, and what breaks the format is none', async () => {
    const bill = await signed(ledgerOf(10))
    const sent = JSON.parse(JSON.stringify(bill)) as SignedBill
    expect(readSignedBill({ ...sent, note: 'x' })).toEqual(bill)
    for (const patch of [{ seq: 0 }, { micros: -1 }, { micros: 1.5 }, { signature: 'AA' }, { ledger: 'x' }, { models: [...sent.models, ...sent.models] }]) {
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
    expect(readStatement({ ...statement, signed: { ...other, ledger: mint(16) } })).toBeNull()
  })
})

describe('what the sharer keeps', () => {
  it('drops the lines a signature covers and keeps the later ones', async () => {
    const ledger = ledgerOf(10, 20, 30)
    const after = takeSigned(ledger, await signed(ledger, 2))
    expect(after.signed?.seq).toBe(2)
    expect(after.lines.map(({ seq }) => seq)).toEqual([3])
    // The same again, or an older one, changes nothing.
    expect(takeSigned(after, await signed(ledger, 2))).toBe(after)
    expect(takeSigned(after, await signed(ledger, 1))).toBe(after)
    expect(billed(after, mint(16), reply(5))!.lines.map(({ seq }) => seq)).toEqual([3, 4])
  })

  it('does not take other figures or another ledger', async () => {
    const ledger = ledgerOf(10, 20)
    const less = await signBill(key.privateKey, parties, LEDGER, { ...totalsOf(ledger.lines), micros: 1 }, NOW)
    expect(takeSigned(ledger, less)).toBe(ledger)
    expect(takeSigned(ledger, { ...(await signed(ledger)), ledger: mint(16) })).toBe(ledger)
  })

  it('goes on from what the person signed when its own record is lost or older, never for less', async () => {
    const bill = await signed(ledgerOf(10, 20, 30))
    expect(takeSigned(null, bill)).toMatchObject({ id: LEDGER, signed: bill, lines: [] })
    expect(takeSigned(ledgerOf(10), bill)).toMatchObject({ signed: bill, lines: [] })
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
    expect(billed(null, LEDGER, reply(0))).toBeNull()
  })

  it('comes back from disk as it was, and not at all when it is not whole', async () => {
    const ledger = takeSigned(ledgerOf(1, 2), await signed(ledgerOf(1, 2), 1))
    const stored = JSON.parse(JSON.stringify(ledger)) as ShareLedger
    expect(readLedger(stored)).toEqual(ledger)
    expect(readLedger({ ...stored, lines: [{ ...stored.lines[0], seq: 5 }] })).toBeNull()
    expect(readLedger(undefined)).toBeNull()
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
