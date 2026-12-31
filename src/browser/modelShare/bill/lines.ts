/**
 * Contract: what a slip names a line and a trace by (F-47). Each is written
 * as fixed bytes and hashed under a label of its own, so the two sides, and
 * anyone who reads a slip later, get the same value from the same line.
 *
 * Security: a slip holds both hashes, so a line or a trace that was changed
 * after it was signed for gives another value. A trace is written as its
 * version, how many numbers it has, and the numbers, so one of any version can
 * be hashed by a side that does not know what its numbers mean.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { concatBytes, source, utf8 } from '../bytes'
import type { BillLine, Trace } from './bill'
import type { EffectivePrice } from './price'

const LINE_LABEL = concatBytes(utf8('velloc-share-line-v1'), Uint8Array.of(0x0a))
const TRACE_LABEL = concatBytes(utf8('velloc-share-trace-v1'), Uint8Array.of(0x0a))
/** Prices are written as whole millionths of a dollar for a million tokens. */
const RATE_UNITS = 1_000_000

const rates = ({ input, output, cacheRead, cacheWrite = input }: EffectivePrice): number[] =>
  [input, output, cacheRead, cacheWrite].map(rate => Math.round(rate * RATE_UNITS))

/** Each as eight bytes, the highest first. */
export function numbers(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 8)
  const view = new DataView(bytes.buffer)
  values.forEach((value, at) => view.setBigUint64(at * 8, BigInt(value)))
  return bytes
}

const short = (...values: number[]): Uint8Array => {
  const bytes = new Uint8Array(values.length * 2)
  const view = new DataView(bytes.buffer)
  values.forEach((value, at) => view.setUint16(at * 2, value))
  return bytes
}

const hashed = async (bytes: Uint8Array): Promise<string> =>
  base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', source(bytes))))

/** Security: every field has a fixed length, and the number of parts comes before them. */
export function lineBytes({ seq, id, row, parts, micros, started, ended, request, reply }: BillLine): Uint8Array {
  return concatBytes(
    numbers(seq), base64UrlDecode(id)!, base64UrlDecode(row)!, numbers(micros, started, ended), base64UrlDecode(request)!, numbers(reply), short(parts.length),
    ...parts.map(({ price, tokens }) => numbers(tokens.input, tokens.cacheRead, tokens.cacheWrite, tokens.output, ...rates(price))),
  )
}

export const lineHash = (line: BillLine): Promise<string> => hashed(concatBytes(LINE_LABEL, lineBytes(line)))

export const traceBytes = ({ v, n }: Trace): Uint8Array => concatBytes(short(v, n.length), numbers(...n))

export const traceHash = (trace: Trace): Promise<string> => hashed(concatBytes(TRACE_LABEL, traceBytes(trace)))
