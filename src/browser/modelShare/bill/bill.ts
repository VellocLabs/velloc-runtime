/**
 * Contract: the bill between one consumer and one sharer (F-47). There is one,
 * over all conversations and models. The sharer creates it and states a line
 * for each reply, numbered from 1 by one count for the whole bill. The consumer
 * checks every line and signs a slip for it, by itself: whether it accepts the
 * line, how long it waited, and what it saw of the call (`trace.ts`). A slip
 * stands alone, and nothing is signed over several lines.
 *
 * Security: the signature is over a fixed layout of bytes with a label of its
 * own, so nothing signed for the channel can pass for a slip, nor the other
 * way round. The slip names both sides, the space and the place it is for, when the bill was
 * created and the line's number: a computer has the same key at every place,
 * so without these a slip for one line would hold for another. It names the
 * line and the trace by their hashes (`lines.ts`), so neither can be changed
 * afterwards. Whatever comes from the other side or from disk is built again
 * from checked fields.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { isSignedWith, type DeviceKey, type SigningPurpose } from '../../deviceKey/deviceKey'
import { concatBytes } from '../bytes'
import { costMicros, readPrice, type EffectivePrice, type TokenCounts } from './price'
import { lineHash, numbers, traceHash } from './lines'

/**
 * Whether a line that is not signed for, not accepted or lost stops anything. Off: every line is checked and gets its
 * slip all the same; a line that does not hold gets one that says so, and no request waits or is refused for it.
 */
export const BILLS_ENFORCED = false

const PURPOSE: SigningPurpose = 'share-slip-v1'
/** How the two came together: both are in one space, which the 16 bytes after the place name. 0 to 2 are taken by other ways. */
export const PAIR_SPACE = 3
/** Lines one statement can hold; a sharer stops serving long before. */
export const BILL_LINES_MAX = 400
const PARTS_MAX = 64
/** A router's reply: the most parts its line states, and the most any of them is priced at, in US dollars per million tokens of any kind. */
export const ROUTED_PARTS_MAX = 8
export const ROUTED_RATE_MAX = 1_000
const TIME_MAX = 2 ** 40
const SEQ_MAX = 2 ** 40
/** Milliseconds. */
const CREATED_MAX = TIME_MAX * 1000
/** A trace's version, and how many numbers one can hold. */
const TRACE_VERSION_MAX = 0xffff
export const TRACE_NUMBERS_MAX = 256
/** No reason a line is refused for has a higher number. */
const REASON_MAX = 255

/** What one model was sent and gave: a reply of a router can have several. */
export type BillPart = { price: EffectivePrice; tokens: TokenCounts }

/**
 * One reply, as the sharer states it. `id` is the consumer's own name for the
 * request. `started` and `ended`: when the sharer began on it and when it
 * counted the reply, unix milliseconds. `request`: the SHA-256 of the
 * request's JSON, base64url. `reply`: the UTF-8 bytes of the reply that was
 * passed on.
 */
export type BillLine = {
  seq: number
  id: string
  row: string
  parts: readonly BillPart[]
  micros: number
  started: number
  ended: number
  request: string
  reply: number
}

/** What a consumer saw of one call: numbers whose meaning the version gives. Version 0 with no numbers: nothing is known. */
export type Trace = { v: number; n: readonly number[] }
export const NO_TRACE: Trace = { v: 0, n: [] }

export const ACCEPTED = 1
export const REFUSED = 2

/**
 * What the consumer says of one line. `state`: `ACCEPTED` or `REFUSED`, and
 * for a refused one `reason` is why, else 0. `firstMs` and `tookMs`: from the
 * moment the request went out to the first of the reply and to its end, by the
 * consumer's clock; 0 when it does not know.
 */
export type SlipHalf = { state: number; reason: number; firstMs: number; tookMs: number; trace: Trace }

/** The consumer's raw public key, the fingerprint of the sharer's, the id of the consumer's place there and that of the space it is in, base64url. */
export type BillParties = { consumer: string; sharer: string; place: string; space: string }

/**
 * One line as the consumer signed for it. `created`: when the sharer made the
 * bill, unix milliseconds. `seq`: the line's number. `line`: the hash of the
 * line, base64url. `at`: unix seconds.
 */
export type Slip = BillParties & SlipHalf & { created: number; seq: number; line: string; at: number; signature: string }

/** What a sharer states: the last slip it took, and every line since. */
export type BillStatement = { created: number; signed: Slip | null; lines: readonly BillLine[] }

export const partsMicros = (parts: readonly BillPart[]): number =>
  parts.reduce((sum, { price, tokens }) => sum + costMicros(price, tokens), 0)

const RATES = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

/** Whether the line of a router's reply may state these parts. */
export const isRoutedWithin = (parts: readonly BillPart[]): boolean =>
  parts.length <= ROUTED_PARTS_MAX && parts.every(({ price }) => RATES.every(rate => (price[rate] ?? 0) <= ROUTED_RATE_MAX))

/**
 * The parts of a router's reply as its line states them, so that it is one
 * the other side takes: no rate above the most, and of too many parts the
 * dearest. What this side spent on the reply is counted apart, in full.
 */
export function routedParts(parts: readonly BillPart[]): BillPart[] {
  const stated = parts.map(part => {
    if (isRoutedWithin([part])) return part
    const price = { ...part.price }
    for (const rate of RATES) {
      const own = price[rate]
      if (own !== undefined) price[rate] = Math.min(own, ROUTED_RATE_MAX)
    }
    return { price, tokens: part.tokens }
  })
  if (stated.length <= ROUTED_PARTS_MAX) return stated
  const dearest = new Set([...stated].sort((a, b) => costMicros(b.price, b.tokens) - costMicros(a.price, a.tokens)).slice(0, ROUTED_PARTS_MAX))
  return stated.filter(part => dearest.has(part))
}

/** Security: every field has a fixed length, 236 bytes together. */
const signedBytes = async ({ consumer, sharer, place, space, created, seq, state, reason, firstMs, tookMs, trace, line, at }: Omit<Slip, 'signature'>): Promise<Uint8Array> =>
  concatBytes(
    Uint8Array.of(PAIR_SPACE), base64UrlDecode(consumer)!, base64UrlDecode(sharer)!, base64UrlDecode(place)!, base64UrlDecode(space)!,
    numbers(created, seq), Uint8Array.of(state, reason), numbers(firstMs, tookMs),
    base64UrlDecode(line)!, base64UrlDecode(await traceHash(trace))!, numbers(at),
  )

/** The slip for `line` of the bill created `created`. */
export async function signSlip(
  key: Pick<DeviceKey, 'sign'>, { consumer, sharer, place, space }: BillParties, created: number, line: BillLine, half: SlipHalf, at: number,
): Promise<Slip> {
  const { state, reason, firstMs, tookMs, trace } = half
  const slip = { consumer, sharer, place, space, created, seq: line.seq, state, reason, firstMs, tookMs, trace, line: await lineHash(line), at }
  return { ...slip, signature: base64UrlEncode(await key.sign(PURPOSE, await signedBytes(slip))) }
}

/** Whether `slip` is between these two for this place in this space and the consumer signed exactly this. */
export async function isSignedBy(parties: BillParties, slip: Slip): Promise<boolean> {
  if (slip.consumer !== parties.consumer || slip.sharer !== parties.sharer || slip.place !== parties.place || slip.space !== parties.space) return false
  return isSignedWith(base64UrlDecode(parties.consumer)!, PURPOSE, base64UrlDecode(slip.signature)!, await signedBytes(slip))
}

// ---- reading -------------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isSeq = (value: unknown): value is number => isCount(value) && value > 0 && value <= SEQ_MAX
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

const isMoment = (value: unknown): value is number => isCount(value) && value <= CREATED_MAX

export function readLine(raw: unknown): BillLine | null {
  if (!isDict(raw)) return null
  const { seq, id, row, micros, started, ended, request, reply } = raw
  const parts = readAll(raw.parts, PARTS_MAX, readPart)
  if (!isSeq(seq) || !isBillId(id) || !isBillId(row) || !isCount(micros) || !parts) return null
  if (!isMoment(started) || !isMoment(ended) || !isBytes(request, 32) || !isCount(reply)) return null
  return { seq, id, row, parts, micros, started, ended, request, reply }
}

export function readTrace(raw: unknown): Trace | null {
  if (!isDict(raw) || !isCount(raw.v) || raw.v > TRACE_VERSION_MAX) return null
  const n = readAll(raw.n, TRACE_NUMBERS_MAX, value => (isCount(value) ? value : null))
  return n && { v: raw.v, n }
}

export function readSlip(raw: unknown): Slip | null {
  if (!isDict(raw)) return null
  const { consumer, sharer, place, space, created, seq, state, reason, firstMs, tookMs, line, at, signature } = raw
  const trace = readTrace(raw.trace)
  if (!isBytes(consumer, 65) || !isBytes(sharer, 32) || !isBytes(place, 16) || !isBytes(space, 16) || !isBytes(signature, 64) || !isBytes(line, 32)) return null
  if (!isCreated(created) || !isSeq(seq) || !trace || !isCount(at) || at > TIME_MAX) return null
  if ((state !== ACCEPTED && state !== REFUSED) || !isCount(reason) || reason > REASON_MAX || (state === ACCEPTED) !== (reason === 0)) return null
  if (!isMoment(firstMs) || !isMoment(tookMs)) return null
  return { consumer, sharer, place, space, created, seq, state, reason, firstMs, tookMs, trace, line, at, signature }
}

/** Lines that do not follow one another, or the slip that was taken last, make it none. */
export function readStatement(raw: unknown): BillStatement | null {
  if (!isDict(raw) || !isCreated(raw.created)) return null
  const signed = raw.signed === null ? null : readSlip(raw.signed)
  if (raw.signed !== null && signed?.created !== raw.created) return null
  const lines = readAll(raw.lines, BILL_LINES_MAX, readLine)
  const from = signed?.seq ?? 0
  if (!lines || lines.some((line, at) => line.seq !== from + at + 1)) return null
  return { created: raw.created, signed, lines }
}
