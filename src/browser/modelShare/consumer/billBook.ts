/**
 * Contract: the consumer's side of the running bill with one sharer (F-47), as
 * pure functions over what the record keeps. A sharer's statement is checked
 * line by line against the requests that were sent; every line that holds is
 * added to the total, which is then ready to be signed. The first that does
 * not hold ends that: it becomes the dispute, and nothing more is added or sent
 * until the person accepts it or takes a new invite.
 *
 * What this side signed always holds, whether or not it still has the requests
 * behind it: when its record is lost, it goes on from the last total it signed.
 * There is one bill with a sharer: another is not looked at.
 *
 * Security: a line has to name a request that was sent and not billed yet, so
 * none is paid twice, and its price has to be one the sharer had on offer, for
 * the one model that was asked and a prompt of that length. A router's price
 * depends on where the request went, and is taken as stated. No reply costs
 * more than a day's allowance.
 * Only a side whose own record is gone takes lines for requests it does not
 * know: once, and together no more than may be used without a signature.
 */
import {
  BILLS_ENFORCED,
  NO_TOTAL,
  addLine,
  isBillId,
  isCreated,
  partsMicros,
  partsTokens,
  readAll,
  readLine,
  readTotal,
  type BillLine,
  type BillStatement,
  type BillTotal,
} from '../bill/bill'
import { atMost } from '../bill/expected'
import { rateOf, samePrice, type ModelPrice } from '../bill/price'

/** A request that was sent and is not billed yet. */
export type AskedReply = {
  id: string
  row: string
  /** Input tokens it was taken for, and the most it can have been. */
  estimated: number
  input: number
  /** The most output tokens it can have given. */
  output: number
}

export type DisputeReason = 'unknown_request' | 'sum' | 'price' | 'input' | 'output'
/** The line that was not accepted, and the most this side takes it for; null: it knows of no such request. */
export type BillDispute = { reason: DisputeReason; line: BillLine; most: { input: number; output: number } | null }

export type BillBook = {
  /** Which bill it is; null before the sharer stated one. */
  created: number | null
  total: BillTotal
  asked: readonly AskedReply[]
  dispute: BillDispute | null
  /** Input tokens of every reply that was accepted: as this side took them, and as the sharer stated them. */
  counted: { estimated: number; stated: number }
}

export const NEW_BOOK: BillBook = { created: null, total: NO_TOTAL, asked: [], dispute: null, counted: { estimated: 0, stated: 0 } }

/** Requests whose fate was never told are forgotten beyond this many. */
const ASKED_MAX = 200

export const withAsked = (book: BillBook, asked: AskedReply): BillBook => ({ ...book, asked: [...book.asked, asked].slice(-ASKED_MAX) })
/** The sharer did not take it. */
export const withoutAsked = (book: BillBook, id: string): BillBook => ({ ...book, asked: book.asked.filter(one => one.id !== id) })

/** Its reply came whole, and all of it was text of `estimated` tokens. */
export const withReply = (book: BillBook, id: string, estimated: number): BillBook => ({
  ...book,
  asked: book.asked.map(one => (one.id === id ? { ...one, output: Math.min(one.output, atMost(estimated)) } : one)),
})

function problemOf(line: BillLine, asked: AskedReply | undefined, prices: readonly ModelPrice[] | null, lineMax: number): DisputeReason | null {
  if (!asked || asked.row !== line.row) return 'unknown_request'
  if (line.micros !== partsMicros(line.parts)) return 'sum'
  if (prices && (line.parts.length !== 1 || !prices.some(known => samePrice(rateOf(known, line.parts[0]!.tokens), line.parts[0]!.price)))) return 'price'
  if (line.micros > lineMax) return 'price'
  // A router's request may have been read by several models; each reads it once.
  if (line.parts.some(({ tokens }) => tokens.input + tokens.cacheRead + tokens.cacheWrite > asked.input)) return 'input'
  return line.parts.some(({ tokens }) => tokens.output > asked.output) ? 'output' : null
}

function counted(book: BillBook, line: BillLine): BillBook {
  const asked = book.asked.find(({ id }) => id === line.id)
  const { input, cacheRead, cacheWrite } = partsTokens(line.parts)
  return {
    ...withoutAsked(book, line.id),
    total: addLine(book.total, line),
    counted: asked
      ? { estimated: book.counted.estimated + asked.estimated, stated: book.counted.stated + input + cacheRead + cacheWrite }
      : book.counted,
  }
}

/**
 * `isOwn`: this side signed `statement.signed`. `pricesOf`: what a model was on
 * offer at; null: its price is not known beforehand.
 * `uncheckedMax`: millionths of a dollar taken for requests lost with the record.
 * `lineMax`: the most one reply can cost.
 */
export function takeStatement(
  before: BillBook,
  statement: BillStatement,
  isOwn: boolean,
  pricesOf: (row: string) => readonly ModelPrice[] | null,
  uncheckedMax: number,
  lineMax = Infinity,
): BillBook {
  const { created, signed, lines } = statement
  if ((signed && !isOwn) || (before.created !== null && before.created !== created)) return before
  // This side's record is lost, or older than what it signed last.
  const isBehind = signed !== null && signed.seq > before.total.seq
  let unchecked = before.created === null || isBehind ? uncheckedMax : 0
  let book: BillBook = { ...before, created, ...(isBehind ? { total: { seq: signed.seq, micros: signed.micros }, dispute: null } : {}) }
  for (const line of lines) {
    if (book.dispute) break
    if (line.seq !== book.total.seq + 1) continue
    const asked = book.asked.find(({ id }) => id === line.id)
    const reason = problemOf(line, asked, pricesOf(line.row), lineMax)
    if (reason === 'unknown_request' && !asked && line.micros === partsMicros(line.parts) && line.micros <= unchecked) {
      unchecked -= line.micros
      book = counted(book, line)
    } else if (reason) book = { ...book, dispute: { reason, line, most: asked ? { input: asked.input, output: asked.output } : null } }
    else book = counted(book, line)
  }
  return book
}

/** The book for a bill the sharer began after losing the one before. */
export const begunAgain = (book: BillBook): BillBook => ({ ...NEW_BOOK, asked: book.asked })

/** The person takes the sharer's figures for the disputed reply. */
export function acceptDisputed(book: BillBook): BillBook {
  const { dispute } = book
  if (!dispute) return book
  const settled = { ...book, dispute: null }
  return dispute.line.seq === book.total.seq + 1 ? counted(settled, dispute.line) : settled
}

// ---- reading back ----------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const REASONS: readonly DisputeReason[] = ['unknown_request', 'sum', 'price', 'input', 'output']

function readAsked(raw: unknown): AskedReply | null {
  if (!isDict(raw)) return null
  const { id, row, estimated, input, output } = raw
  return isBillId(id) && isBillId(row) && isCount(estimated) && isCount(input) && isCount(output) ? { id, row, estimated, input, output } : null
}

function readDispute(raw: unknown): BillDispute | null {
  if (!isDict(raw)) return null
  const line = readLine(raw.line)
  const reason = REASONS.find(known => known === raw.reason)
  if (!line || !reason) return null
  const { input, output } = isDict(raw.most) ? raw.most : {}
  return { reason, line, most: isCount(input) && isCount(output) ? { input, output } : null }
}

/** One that cannot be read starts anew: the sharer's next statement has what was signed. */
export function readBook(raw: unknown): BillBook {
  if (!isDict(raw)) return NEW_BOOK
  const { created } = raw
  const total = readTotal(raw.total)
  const asked = readAll(raw.asked, ASKED_MAX, readAsked)
  if (!(created === null || isCreated(created)) || !total || !asked) return NEW_BOOK
  const { estimated, stated } = isDict(raw.counted) ? raw.counted : {}
  return {
    created, total, asked,
    dispute: BILLS_ENFORCED ? readDispute(raw.dispute) : null,
    counted: isCount(estimated) && isCount(stated) ? { estimated, stated } : NEW_BOOK.counted,
  }
}
