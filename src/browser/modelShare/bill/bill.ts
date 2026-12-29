/**
 * Contract: the bill between one consumer and one sharer (F-47). There is one,
 * with one total over all conversations and models. The sharer creates it and
 * states a line for each reply, numbered from 1; both sides add the lines up to
 * the same total. The consumer signs the total, never a line, and a later
 * signature takes the place of the one before.
 *
 * Security: the signature is over a fixed layout of bytes with a label of its
 * own, so nothing signed for the channel can pass for a bill, nor the other
 * way round. The bill names both sides and when it was created. Whatever comes from the other
 * side or from disk is built again from checked fields.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { concatBytes, source, utf8 } from '../bytes'
import { costMicros, readPrice, type EffectivePrice, type TokenCounts } from './price'

/**
 * Whether a bill that is not signed, not accepted or lost stops anything. Off: the whole exchange runs, what it finds
 * is logged, and no request waits or is refused for it.
 */
export const BILLS_ENFORCED = false

/** Security: what is signed while bills stop nothing is signed unchecked, and never holds once they do. */
const BILL_LABEL = { enforced: utf8('velloc-share-bill-v1'), trial: utf8('velloc-share-bill-trial-v1') }
const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const
/** Lines one statement can hold; a sharer stops serving long before. */
export const BILL_LINES_MAX = 400
const PARTS_MAX = 64
const TIME_MAX = 2 ** 40
/** Of a signed total, so that the lines after it can always be numbered and added up. */
const SEQ_MAX = 2 ** 40
const MICROS_MAX = 2 ** 50
/** Milliseconds. */
const CREATED_MAX = TIME_MAX * 1000

/** What one model was sent and gave: a reply of a router can have several. */
export type BillPart = { price: EffectivePrice; tokens: TokenCounts }

/** One reply. `id` is the consumer's own name for the request. */
export type BillLine = { seq: number; id: string; row: string; parts: readonly BillPart[]; micros: number }

/** Everything up to and with line `seq`, in millionths of a dollar. */
export type BillTotal = { seq: number; micros: number }
export const NO_TOTAL: BillTotal = { seq: 0, micros: 0 }

/** The consumer's raw public key and the fingerprint of the sharer's, base64url. */
export type BillParties = { consumer: string; sharer: string }

/** The bill as the consumer agreed to it. `created`: when the sharer made it, unix milliseconds. `at`: unix seconds. */
export type SignedBill = BillParties & BillTotal & { created: number; at: number; signature: string }

/** What a sharer states: the bill as it was last signed, and every line since. */
export type BillStatement = { created: number; signed: SignedBill | null; lines: readonly BillLine[] }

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

/** `total` with the line that follows it. */
export const addLine = (total: BillTotal, line: BillLine): BillTotal => ({ seq: line.seq, micros: total.micros + line.micros })

function numbers(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 8)
  const view = new DataView(bytes.buffer)
  values.forEach((value, at) => view.setBigUint64(at * 8, BigInt(value)))
  return bytes
}

/** Security: every field after the label has a fixed length. */
const signedBytes = ({ consumer, sharer, created, seq, micros, at }: Omit<SignedBill, 'signature'>, isEnforced: boolean): Uint8Array =>
  concatBytes(
    BILL_LABEL[isEnforced ? 'enforced' : 'trial'], base64UrlDecode(consumer)!, base64UrlDecode(sharer)!, numbers(created, seq, micros, at),
  )

export async function signBill(
  key: CryptoKey, { consumer, sharer }: BillParties, created: number, { seq, micros }: BillTotal, at: number, isEnforced = BILLS_ENFORCED,
): Promise<SignedBill> {
  const bill = { consumer, sharer, created, seq, micros, at }
  const signature = await crypto.subtle.sign(ECDSA, key, source(signedBytes(bill, isEnforced)))
  return { ...bill, signature: base64UrlEncode(new Uint8Array(signature)) }
}

/** Whether `bill` is between these two and the consumer signed exactly this, for what bills count for now. */
export async function isSignedBy(parties: BillParties, bill: SignedBill, isEnforced = BILLS_ENFORCED): Promise<boolean> {
  if (bill.consumer !== parties.consumer || bill.sharer !== parties.sharer) return false
  try {
    const key = await crypto.subtle.importKey(
      'raw', source(base64UrlDecode(parties.consumer)!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    )
    return await crypto.subtle.verify(ECDSA, key, source(base64UrlDecode(bill.signature)!), source(signedBytes(bill, isEnforced)))
  } catch {
    return false
  }
}

// ---- reading -------------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
/** That of a line, which can follow any total. */
const isSeq = (value: unknown): value is number => isCount(value) && value > 0 && value <= SEQ_MAX * 2
export const isCreated = (value: unknown): value is number => isCount(value) && value > 0 && value <= CREATED_MAX
const isBytes = (value: unknown, length: number): value is string => typeof value === 'string' && base64UrlDecode(value)?.byteLength === length
export const isBillId = (value: unknown): value is string => isBytes(value, 16)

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

export const readTotal = (raw: unknown): BillTotal | null =>
  isDict(raw) && isCount(raw.seq) && raw.seq <= SEQ_MAX && isCount(raw.micros) && raw.micros <= MICROS_MAX
    ? { seq: raw.seq, micros: raw.micros }
    : null

export function readSignedBill(raw: unknown): SignedBill | null {
  const total = readTotal(raw)
  if (!total || total.seq === 0) return null
  const { consumer, sharer, created, at, signature } = raw as Dict
  if (!isBytes(consumer, 65) || !isBytes(sharer, 32) || !isBytes(signature, 64)) return null
  return isCreated(created) && isCount(at) && at <= TIME_MAX ? { consumer, sharer, created, ...total, at, signature } : null
}

/** Lines that do not follow one another, or what was signed, make it none. */
export function readStatement(raw: unknown): BillStatement | null {
  if (!isDict(raw) || !isCreated(raw.created)) return null
  const signed = raw.signed === null ? null : readSignedBill(raw.signed)
  if (raw.signed !== null && signed?.created !== raw.created) return null
  const lines = readAll(raw.lines, BILL_LINES_MAX, readLine)
  const from = signed?.seq ?? 0
  if (!lines || lines.some((line, at) => line.seq !== from + at + 1)) return null
  return { created: raw.created, signed, lines }
}
