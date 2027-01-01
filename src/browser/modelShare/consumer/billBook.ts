/**
 * Contract: the consumer's side of the running bill with one sharer (F-47), as
 * pure functions over what the record keeps. A sharer's statement is checked
 * line by line against the requests that were sent, and every line gets a slip
 * of its own that says whether it holds, with what this side saw of the call.
 * While bills stop nothing, a line that does not hold gets a slip that says so
 * and the next one is looked at. Once they do, the first such line ends that:
 * it becomes the dispute, and nothing more is signed or sent until the person
 * accepts it or takes a new invite.
 *
 * A slip the sharer has not said it took is kept and handed over again. What
 * this side signed for always holds, whether or not it still has the requests
 * behind it: when its record is lost, it goes on from the last slip the sharer
 * shows. There is one bill with a sharer: another is not looked at.
 *
 * Security: a line has to name a request that was sent and not billed yet, so
 * none is paid twice, and its price has to be the one the model was first
 * offered at, for the one that was asked and a prompt of that length. A router's price
 * depends on where the request went: it is taken as stated up to a highest
 * price, for a few parts at most. No reply costs
 * more than a day's allowance. A line also has to name the request by its
 * hash, to have taken no longer than this side waited, and to state no longer
 * a reply than came. A number is signed for once: a line with one that was
 * signed for already gets nothing new.
 * Only a side whose own record is gone takes lines for requests it does not
 * know: once, and together no more than may be used without a signature. It
 * is gone when the sharer shows a slip of this side's own for a line further
 * on than the record goes; a bill this side has nothing of yet shows none.
 */
import {
  ACCEPTED,
  BILLS_ENFORCED,
  NO_TRACE,
  REFUSED,
  isBillId,
  isCreated,
  isRoutedWithin,
  partsMicros,
  readAll,
  readLine,
  readSlip,
  type BillLine,
  type BillStatement,
  type Slip,
  type SlipHalf,
  type Trace,
} from '../bill/bill'
import { rateOf, samePrice, type ModelPrice } from '../bill/price'

/** A request that was sent and is not billed yet. */
export type AskedReply = {
  id: string
  row: string
  /** The most input tokens it can have been. */
  input: number
  /** The most output tokens it can have given. */
  output: number
  /** The SHA-256 of its JSON, base64url. */
  request: string
  /** When it was sent, unix milliseconds. */
  at: number
  /** The most its reply may cost, in millionths of a dollar, as the sharer's offer allowed when it was sent or at any time since; 0: no offer said. */
  most: number
}

/** `record`: the times or the length the line states are not what this side saw. */
export type DisputeReason = 'unknown_request' | 'sum' | 'price' | 'input' | 'output' | 'record'
/** What a slip says a line was refused for. A number once given to a reason is never given to another. */
export const REASON_IDS: Readonly<Record<DisputeReason, number>> = { unknown_request: 1, sum: 2, price: 3, input: 4, output: 5, record: 6 }
/** The line that was not accepted, and the most this side takes it for; null: it knows of no such request. */
export type BillDispute = { reason: DisputeReason; line: BillLine; most: { input: number; output: number } | null }

export type BillBook = {
  /** Which bill it is; null before the sharer stated one. */
  created: number | null
  /** The number of the last line that has its slip. */
  seq: number
  /** What this side accepted and refused so far, for its own eyes: millionths of a dollar, and how many lines. */
  micros: number
  refused: number
  refusedMicros: number
  asked: readonly AskedReply[]
  dispute: BillDispute | null
  /** The slips the sharer has not said it took, the oldest first. */
  slips: readonly Slip[]
  /** The line the person took the sharer's figures for, until it has its slip. */
  byHand: BillLine | null
}

export const NEW_BOOK: BillBook = { created: null, seq: 0, micros: 0, refused: 0, refusedMicros: 0, asked: [], dispute: null, slips: [], byHand: null }

/** Requests whose fate was never told are forgotten beyond this many. */
const ASKED_MAX = 200
/** Slips kept for a sharer that has not taken them: it states no more lines than this without one. */
const SLIPS_MAX = 100

export const withAsked = (book: BillBook, asked: AskedReply): BillBook => ({ ...book, asked: [...book.asked, asked].slice(-ASKED_MAX) })
/** An offer allows a reply to cost `most`: so may every request that is under way, whatever a later offer allows. */
export function withMost(book: BillBook, most: number): BillBook {
  if (book.asked.every(asked => asked.most >= most)) return book
  return { ...book, asked: book.asked.map(asked => (asked.most >= most ? asked : { ...asked, most })) }
}
/** The sharer did not take it. */
export const withoutAsked = (book: BillBook, id: string): BillBook => ({ ...book, asked: book.asked.filter(one => one.id !== id) })

/** What a model was agreed to cost; null: a router's, which is not known beforehand; undefined: it was never offered. */
export type AgreedPrice = ModelPrice | null | undefined

/** What this side saw of one call. `bytes`: of the reply so far; `isWhole`: that is all of it; `isOpen`: more of it may come. */
export type SeenCall = { bytes: number; isWhole: boolean; isOpen: boolean; firstMs: number; tookMs: number; trace: Trace }

/** What this side saw of the replies, to hold a statement against, and how a line gets its slip. */
export type Seen = {
  /** Whether a line that does not hold stops everything until the person decides. Otherwise its slip says that it is refused. */
  isEnforced: boolean
  /** Unix milliseconds. */
  now: number
  /** Undefined for a call this side knows nothing of any more. */
  call(id: string): SeenCall | undefined
  /** Null when nothing can be signed now: the line is left for the next statement. */
  slip(line: BillLine, half: SlipHalf): Promise<Slip | null>
  /** Told of every line whose slip says that it is refused. */
  refused?(reason: DisputeReason, line: BillLine): void
}

/** Security: the sharer states the amounts, and a sum that is no whole number any more could not be read back. */
const sumOf = (a: number, b: number): number => Math.min(a + b, Number.MAX_SAFE_INTEGER)

/** Both were built by `readLine`, so the same line has the same text. */
const isSameLine = (a: BillLine | null, b: BillLine): boolean => a !== null && JSON.stringify(a) === JSON.stringify(b)

/** A sharer's clock and this one's tell the same length of time this closely. */
const TIME_SLACK_MS = 60_000

function problemOf(line: BillLine, asked: AskedReply | undefined, price: AgreedPrice, lineMax: number, seen: Seen): DisputeReason | null {
  if (!asked || asked.row !== line.row || asked.request !== line.request) return 'unknown_request'
  if (line.micros !== partsMicros(line.parts)) return 'sum'
  if (price === undefined) return 'price'
  if (price && (line.parts.length !== 1 || !samePrice(rateOf(price, line.parts[0]!.tokens), line.parts[0]!.price))) return 'price'
  if (price === null && !isRoutedWithin(line.parts)) return 'price'
  // The sharer may allow less by now than when it took the request.
  if (line.micros > Math.max(lineMax, asked.most)) return 'price'
  // A router's request may have been read by several models; each reads it once.
  if (line.parts.some(({ tokens }) => tokens.input + tokens.cacheRead + tokens.cacheWrite > asked.input)) return 'input'
  if (line.parts.some(({ tokens }) => tokens.output > asked.output)) return 'output'
  // The sharer worked on it between the moment it was sent and now, whatever its clock says.
  if (line.ended < line.started || line.ended - line.started > seen.now - asked.at + TIME_SLACK_MS) return 'record'
  const call = seen.call(line.id)
  return call?.isWhole && line.reply > call.bytes ? 'record' : null
}

/**
 * `isOwn`: this side signed `statement.signed`.
 * `uncheckedMax`: millionths of a dollar taken for requests lost with the record, when the statement shows that it is lost.
 * `lineMax`: the most one reply can cost as the sharer's offer is now; a request that was sent under an offer that allowed more is held to that.
 */
export async function takeStatement(
  before: BillBook,
  statement: BillStatement,
  isOwn: boolean,
  priceOf: (row: string) => AgreedPrice,
  uncheckedMax: number,
  lineMax: number,
  seen: Seen,
): Promise<BillBook> {
  const { created, signed, lines } = statement
  if ((signed && !isOwn) || (before.created !== null && before.created !== created)) return before
  // This side's record is lost, or older than what it signed for last.
  const isBehind = signed !== null && signed.seq > before.seq
  // A new bill shows no such slip.
  let unchecked = isBehind ? uncheckedMax : 0
  let book: BillBook = { ...before, created, ...(isBehind ? { seq: signed.seq, dispute: null } : {}) }
  // The sharer has every slip up to the one it shows.
  if (signed && book.slips.some(slip => slip.seq <= signed.seq)) book = { ...book, slips: book.slips.filter(slip => slip.seq > signed.seq) }
  for (const line of lines) {
    if (book.dispute) break
    // One that has its slip gets no other; one further on waits for those before it.
    if (line.seq !== book.seq + 1) continue
    const call = seen.call(line.id)
    // Another reply can bring the line before the end of this one is here, and a slip says how it ended.
    if (call?.isOpen) break
    const asked = book.asked.find(({ id }) => id === line.id)
    let reason = problemOf(line, asked, priceOf(line.row), lineMax, seen)
    if (reason === 'unknown_request' && !asked && line.micros === partsMicros(line.parts) && line.micros <= unchecked) {
      unchecked -= line.micros
      reason = null
    }
    // Security: for these figures only, not for others stated under the same number later.
    if (reason && isSameLine(book.byHand, line)) reason = null
    if (reason && seen.isEnforced) {
      book = { ...book, dispute: { reason, line, most: asked ? { input: asked.input, output: asked.output } : null } }
      break
    }
    const slip = await seen.slip(line, {
      state: reason ? REFUSED : ACCEPTED,
      reason: reason ? REASON_IDS[reason] : 0,
      firstMs: call?.firstMs ?? 0,
      tookMs: call?.tookMs ?? 0,
      trace: call?.trace ?? NO_TRACE,
    })
    if (!slip) break
    if (reason) seen.refused?.(reason, line)
    book = {
      ...withoutAsked(book, line.id),
      seq: line.seq,
      micros: sumOf(book.micros, reason ? 0 : line.micros),
      refused: book.refused + (reason ? 1 : 0),
      refusedMicros: sumOf(book.refusedMicros, reason ? line.micros : 0),
      slips: [...book.slips, slip].slice(-SLIPS_MAX),
      byHand: book.byHand?.seq === line.seq ? null : book.byHand,
    }
  }
  return book
}

/** The book for a bill the sharer began after losing the one before. */
export const begunAgain = (book: BillBook): BillBook => ({ ...NEW_BOOK, asked: book.asked })

/** The person takes the sharer's figures for the disputed reply: its line gets a slip that accepts it. */
export function acceptDisputed(book: BillBook): BillBook {
  const { dispute } = book
  if (!dispute) return book
  return { ...book, dispute: null, byHand: dispute.line.seq === book.seq + 1 ? dispute.line : book.byHand }
}

// ---- reading back ----------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const REASONS = Object.keys(REASON_IDS) as DisputeReason[]

function readAsked(raw: unknown): AskedReply | null {
  if (!isDict(raw)) return null
  const { id, row, input, output, request, at, most } = raw
  if (!isBillId(id) || !isBillId(row) || !isCount(input) || !isCount(output)) return null
  return typeof request === 'string' && isCount(at) ? { id, row, input, output, request, at, most: isCount(most) ? most : 0 } : null
}

function readDispute(raw: unknown): BillDispute | null {
  if (!isDict(raw)) return null
  const line = readLine(raw.line)
  const reason = REASONS.find(known => known === raw.reason)
  if (!line || !reason) return null
  const { input, output } = isDict(raw.most) ? raw.most : {}
  return { reason, line, most: isCount(input) && isCount(output) ? { input, output } : null }
}

/** One that cannot be read starts anew: the sharer's next statement has the last slip it took. */
export function readBook(raw: unknown): BillBook {
  if (!isDict(raw)) return NEW_BOOK
  const { created, seq, micros, refused, refusedMicros, byHand } = raw
  const asked = readAll(raw.asked, ASKED_MAX, readAsked)
  const slips = readAll(raw.slips, SLIPS_MAX, readSlip)
  if (!(created === null || isCreated(created)) || !asked || !slips) return NEW_BOOK
  if (!isCount(seq) || !isCount(micros) || !isCount(refused) || !isCount(refusedMicros)) return NEW_BOOK
  return {
    created, seq, micros, refused, refusedMicros, asked, slips,
    dispute: BILLS_ENFORCED ? readDispute(raw.dispute) : null,
    byHand: BILLS_ENFORCED ? readLine(byHand) : null,
  }
}
