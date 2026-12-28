/**
 * Contract: the running bill between one consumer and one sharer (F-47). The
 * sharer states a line for each reply, numbered from 1; both sides add the
 * lines up to the same totals, over all conversations and models. The consumer
 * signs totals, never a line, and a later signature covers everything before.
 *
 * Security: the signature is over a fixed layout of bytes with a label of its
 * own, so nothing signed for the channel can pass for a bill, nor the other
 * way round. It names both sides and the ledger. Whatever comes from the other
 * side or from disk is built again from checked fields.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { concatBytes, source, utf8 } from '../bytes'
import { costMicros, readPrice, type EffectivePrice, type TokenCounts } from './price'

const BILL_LABEL = utf8('velloc-share-bill-v1')
const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const
/** Lines one statement can hold; a sharer stops serving long before. */
export const BILL_LINES_MAX = 400
const PARTS_MAX = 64
const MODELS_MAX = 5000
const TIME_MAX = 2 ** 40

/** What one model was sent and gave: a reply of a router can have several. */
export type BillPart = { price: EffectivePrice; tokens: TokenCounts }

/** One reply. `id` is the consumer's own name for the request. */
export type BillLine = { seq: number; id: string; row: string; parts: readonly BillPart[]; micros: number }

export type ModelTotal = TokenCounts & { row: string }
/** Everything up to and with line `seq`. `models` is in the order of the row ids. */
export type BillTotals = { seq: number; micros: number; models: readonly ModelTotal[] }
export const NO_TOTALS: BillTotals = { seq: 0, micros: 0, models: [] }

/** Totals the consumer agreed to. `at`: unix seconds. */
export type SignedBill = BillTotals & { ledger: string; at: number; signature: string }

/** What a sharer states: the last totals that were signed, and every line since. */
export type BillStatement = { ledger: string; signed: SignedBill | null; lines: readonly BillLine[] }

/** The consumer's raw public key and the fingerprint of the sharer's, base64url. */
export type BillParties = { consumer: string; sharer: string }

export const partsMicros = (parts: readonly BillPart[]): number =>
  parts.reduce((sum, { price, tokens }) => sum + costMicros(price, tokens), 0)

const NO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const plus = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})
export const partsTokens = (parts: readonly BillPart[]): TokenCounts =>
  parts.reduce((sum, { tokens }) => plus(sum, tokens), NO_TOKENS)

/** `totals` with the line that follows them. */
export function addLine(totals: BillTotals, line: BillLine): BillTotals {
  const tokens = plus(totals.models.find(({ row }) => row === line.row) ?? NO_TOKENS, partsTokens(line.parts))
  const models = [...totals.models.filter(({ row }) => row !== line.row), { row: line.row, ...tokens }]
  return { seq: line.seq, micros: totals.micros + line.micros, models: models.sort((a, b) => (a.row < b.row ? -1 : 1)) }
}

const COUNTS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

export const sameTotals = (a: BillTotals, b: BillTotals): boolean =>
  a.seq === b.seq && a.micros === b.micros && a.models.length === b.models.length &&
  a.models.every((model, at) => model.row === b.models[at]!.row && COUNTS.every(count => model[count] === b.models[at]![count]))

function numbers(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 8)
  const view = new DataView(bytes.buffer)
  values.forEach((value, at) => view.setBigUint64(at * 8, BigInt(value)))
  return bytes
}

/** Security: every field has a fixed length but the list of models, whose length is named before it. */
function signedBytes({ consumer, sharer }: BillParties, bill: Omit<SignedBill, 'signature'>): Uint8Array {
  return concatBytes(
    BILL_LABEL,
    base64UrlDecode(bill.ledger)!,
    base64UrlDecode(consumer)!,
    base64UrlDecode(sharer)!,
    numbers(bill.seq, bill.micros, bill.at, bill.models.length),
    ...bill.models.flatMap(model => [base64UrlDecode(model.row)!, numbers(...COUNTS.map(count => model[count]))]),
  )
}

export async function signBill(key: CryptoKey, parties: BillParties, ledger: string, totals: BillTotals, at: number): Promise<SignedBill> {
  const bill = { ledger, seq: totals.seq, micros: totals.micros, models: totals.models, at }
  const signature = await crypto.subtle.sign(ECDSA, key, source(signedBytes(parties, bill)))
  return { ...bill, signature: base64UrlEncode(new Uint8Array(signature)) }
}

/** Whether the consumer named in `parties` signed exactly this bill. */
export async function isSignedBy(parties: BillParties, bill: SignedBill): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      'raw', source(base64UrlDecode(parties.consumer)!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    )
    return await crypto.subtle.verify(ECDSA, key, source(base64UrlDecode(bill.signature)!), source(signedBytes(parties, bill)))
  } catch {
    return false
  }
}

// ---- reading -------------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isSeq = (value: unknown): value is number => isCount(value) && value > 0
export const isBillId = (value: unknown): value is string => typeof value === 'string' && base64UrlDecode(value)?.byteLength === 16

function readCounts(raw: Dict): TokenCounts | null {
  const { input, output, cacheRead, cacheWrite } = raw
  return isCount(input) && isCount(output) && isCount(cacheRead) && isCount(cacheWrite) ? { input, output, cacheRead, cacheWrite } : null
}

/** Every item of `raw` read by `one`, or null when it is no list, too long, or one of them cannot be read. */
export function readAll<T>(raw: unknown, most: number, one: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length > most) return null
  const read = (raw as unknown[]).map(one)
  return read.includes(null) ? null : (read as T[])
}

function readPart(raw: unknown): BillPart | null {
  if (!isDict(raw) || !isDict(raw.tokens)) return null
  const price = readPrice(raw.price)
  const tokens = readCounts(raw.tokens)
  return price && tokens ? { price, tokens } : null
}

export function readLine(raw: unknown): BillLine | null {
  if (!isDict(raw)) return null
  const { seq, id, row, micros } = raw
  const parts = readAll(raw.parts, PARTS_MAX, readPart)
  return isSeq(seq) && isBillId(id) && isBillId(row) && isCount(micros) && parts ? { seq, id, row, parts, micros } : null
}

function readModel(raw: unknown): ModelTotal | null {
  const counts = isDict(raw) ? readCounts(raw) : null
  return counts && isBillId((raw as Dict).row) ? { row: (raw as Dict).row as string, ...counts } : null
}

export function readTotals(raw: unknown): BillTotals | null {
  if (!isDict(raw) || !isCount(raw.seq) || !isCount(raw.micros)) return null
  const models = readAll(raw.models, MODELS_MAX, readModel)
  // In one order only, each once: other bytes would be signed otherwise.
  if (!models || models.some((model, at) => at > 0 && models[at - 1]!.row >= model.row)) return null
  return { seq: raw.seq, micros: raw.micros, models }
}

export function readSignedBill(raw: unknown): SignedBill | null {
  const totals = readTotals(raw)
  if (!totals || totals.seq === 0) return null
  const { ledger, at, signature } = raw as Dict
  if (!isBillId(ledger) || !isCount(at) || at > TIME_MAX) return null
  if (typeof signature !== 'string' || base64UrlDecode(signature)?.byteLength !== 64) return null
  return { ...totals, ledger, at, signature }
}

/** Lines that do not follow one another, or what was signed, make it none. */
export function readStatement(raw: unknown): BillStatement | null {
  if (!isDict(raw) || !isBillId(raw.ledger)) return null
  const signed = raw.signed === null ? null : readSignedBill(raw.signed)
  if (raw.signed !== null && signed?.ledger !== raw.ledger) return null
  const lines = readAll(raw.lines, BILL_LINES_MAX, readLine)
  const from = signed?.seq ?? 0
  if (!lines || lines.some((line, at) => line.seq !== from + at + 1)) return null
  return { ledger: raw.ledger, signed, lines }
}
