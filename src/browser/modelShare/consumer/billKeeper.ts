/**
 * Contract: keeps the bill with each sharer (F-47). A statement comes with the
 * end of a reply; every line of it gets a slip, and `sharedSource` sends the
 * slips back at once. Every request carries the ones the sharer has not said
 * it took, whichever conversation it is from, so one that was lost on its way
 * is made up for. What this side saw of a call (how long it waited, and the
 * trace) is remembered until the line for it comes. Every line is kept with
 * its slip (`history`).
 */
import { base64UrlEncode } from '../base64url'
import { BILLS_ENFORCED, isSignedBy, readStatement, signSlip, type BillLine, type BillParties, type BillStatement, type Slip } from '../bill/bill'
import { mostInput } from '../bill/expected'
import type { ShareHistory } from '../bill/history'
import { MICROS_PER_UNIT, signingBase, unsignedMax } from '../bill/price'
import { WAY_DIRECT, WAY_RELAY, createReplyCount, kindOf, requestNumbers, traceOf } from '../bill/trace'
import type { ModelShareChunk, ModelShareOffer } from '../wire'
import { acceptDisputed, begunAgain, takeStatement, withAsked, withMost, withoutAsked, type AgreedPrice, type BillBook, type Seen, type SeenCall } from './billBook'
import type { DeviceKey } from '../../deviceKey/deviceKey'
import type { SharedProviderRecord } from './sharedProviders'
import type { LinkWay } from './sharerConnection'

/** A request goes without its slips rather than wait longer. */
const SIGN_WAIT_MS = 2_000
const NO_LIMIT = 1_000_000_000
/** A statement is checked again when the record changed under it; one that still cannot be taken comes with the next reply. */
const TAKE_TRIES = 3
/** Calls that are remembered until their line comes. */
const CALLS_MAX = 400
/** Lines about requests this side does not know that are kept of one sharer, who could make up any number of them. */
const UNKNOWN_KEPT = 400
/** Slips one message carries; the rest go with the next. */
const SLIPS_SENT = 50

export type BillKeeperPorts = {
  record(providerId: string): SharedProviderRecord | undefined
  save(providerId: string, bills: BillBook): void
  /** The key the place of `record` was taken with; null when this computer has it no more. */
  key(record: SharedProviderRecord): Promise<DeviceKey | null>
  /** Unix seconds. */
  now(): number
  log(message: string): void
  /** Where lines are kept with their slips; absent: nowhere. */
  history?: ShareHistory
  /** `BILLS_ENFORCED` unless said otherwise: whether what is not accepted stops the requests. */
  enforce?: boolean
}

/** One request under way. */
export type BilledRequest = {
  /** What the sharer bills it under. */
  id: string
  /** It is about to go out. `same`: how many bytes of it begin alike with an earlier one (`sharedStart.ts`); `way`: over which connection. */
  sent(same: number, way: LinkWay): void
  /** More of its reply came; `isWhole`: that was its end. */
  got(chunks: readonly ModelShareChunk[], isWhole: boolean): void
  /** Nothing more of its reply is taken, however it ended. */
  over(): void
  /** The sharer did not take it. */
  refused(): void
}

/** The most one reply can cost under an offer, in millionths of a dollar: all that the period gave this person, down to the floor. */
const lineMaxOf = ({ balance }: ModelShareOffer): number =>
  balance.floor === null ? Number.MAX_SAFE_INTEGER : Math.min((balance.start + balance.added - balance.floor) * MICROS_PER_UNIT, Number.MAX_SAFE_INTEGER)

export type BillKeeper = {
  /** `hash`: that of the request's JSON; `querySource`: the caller's tag. Null while the sharer's figures are disputed: nothing is sent then. */
  begin(providerId: string, row: string, request: Record<string, unknown>, hash: string, querySource?: string): BilledRequest | null
  /** The sharer's offer changed to this one: a request that is under way may still cost what the offers since it was sent allowed. */
  offered(providerId: string, offer: ModelShareOffer): void
  /** Once every statement that came is checked: the slips the sharer has not taken, to send along; none when that takes too long. */
  toSend(providerId: string): Promise<readonly Slip[] | undefined>
  /** What the sharer states, as it came. */
  take(providerId: string, statement: unknown): Promise<void>
  isDisputed(providerId: string): boolean
  /** The person takes the sharer's figures. */
  accept(providerId: string): void
  dispose(): void
}

type Call = {
  kind: number
  request: readonly number[]
  same: number
  /** `WAY_DIRECT` or `WAY_RELAY`; 0 until it went out. */
  way: number
  reply: ReturnType<typeof createReplyCount>
  isWhole: boolean
  isOver: boolean
  /** Unix milliseconds; 0 until it happened. */
  sentAt: number
  firstAt: number
  endedAt: number
}

export function createBillKeeper(ports: BillKeeperPorts): BillKeeper {
  const enforce = ports.enforce ?? BILLS_ENFORCED
  /** Statements of one sharer are taken in the order they came. */
  const taking = new Map<string, Promise<void>>()
  /** By request. One that is not here any more is not known. */
  const calls = new Map<string, Call>()
  /** By sharer: how many such lines were kept. */
  const unknown = new Map<string, number>()
  let disposed = false

  const bookOf = (id: string): BillBook | undefined => ports.record(id)?.bills
  const change = (id: string, step: (book: BillBook) => BillBook): void => {
    const book = bookOf(id)
    if (!book) return
    const next = step(book)
    if (next !== book) ports.save(id, next)
  }
  /** Null while no place is taken, or the sharer did not say which space it is in. */
  const partiesOf = ({ deviceKey, sharerFingerprint, credentialId, space }: SharedProviderRecord): BillParties | null =>
    deviceKey === null || credentialId === null || space === null ? null : { consumer: deviceKey, sharer: sharerFingerprint, place: credentialId, space }

  const priceOf = ({ prices }: SharedProviderRecord) => (row: string): AgreedPrice => prices[row]

  /** What was seen of every call a statement may name, worked out before it is checked. */
  const seenCalls = (lines: readonly BillLine[]): Map<string, SeenCall> => {
    const seen = new Map<string, SeenCall>()
    for (const { id } of lines) {
      const call = calls.get(id)
      if (!call) continue
      const span = (to: number): number => (call.sentAt > 0 && to >= call.sentAt ? to - call.sentAt : 0)
      seen.set(id, {
        bytes: call.reply.bytes(),
        isWhole: call.isWhole,
        isOpen: !call.isWhole && !call.isOver,
        firstMs: span(call.firstAt),
        tookMs: span(call.endedAt),
        trace: traceOf(call.kind, call.request, call.same, call.reply.numbers(call.isWhole), call.way),
      })
    }
    return seen
  }

  const takeRead = async (id: string, statement: BillStatement): Promise<void> => {
    const record = ports.record(id)
    if (!record) return
    const parties = partiesOf(record)
    const isOwn = statement.signed !== null && parties !== null && (await isSignedBy(parties, statement.signed))
    const key = await ports.key(record)
    for (let tries = 0; tries < TAKE_TRIES; tries += 1) {
      const now = ports.record(id)
      // Another place meanwhile: this is about the last one.
      if (!now || now.credentialId !== record.credentialId) return
      const book = now.bills
      const balance = now.offer?.balance
      // What the period gave this person, of which a part may go unsigned.
      const had = balance ? balance.start + balance.added : 0
      // No reply costs more than all of that down to the floor.
      const lineMax = now.offer ? lineMaxOf(now.offer) : Number.MAX_SAFE_INTEGER
      const known = seenCalls(statement.lines)
      const step = async (from: BillBook, uncheckedMax: number): Promise<{ book: BillBook; refusals: string[]; made: [BillLine, Slip][] }> => {
        const refusals: string[] = []
        const made: [BillLine, Slip][] = []
        const seen: Seen = {
          isEnforced: enforce,
          now: ports.now() * 1000,
          call: request => known.get(request),
          refused: (reason, line) => void refusals.push(`reply ${line.seq} (${reason}), ${line.micros} millionths of a dollar`),
          async slip(line, half) {
            if (!key || !parties) return null
            const slip = await signSlip(key, parties, statement.created, line, half, ports.now())
            made.push([line, slip])
            return slip
          },
        }
        return { book: await takeStatement(from, statement, isOwn, priceOf(now), uncheckedMax, lineMax, seen), refusals, made }
      }
      let taken = await step(book, balance ? unsignedMax(signingBase(balance.period, had)) : 0)
      // While nothing hangs on it, a sharer who lost the bill and began a new one is followed.
      // Security: this side's record is not lost, so nothing is taken unchecked: any number of bills could be begun.
      if (!enforce && book.created !== null && statement.created > book.created) {
        const anew = begunAgain(book)
        const again = await step(anew, 0)
        if (again.book !== anew) taken = again
      }
      // A request began or ended while that was worked out.
      if (bookOf(id) !== book) continue
      const { book: next, refusals, made } = taken
      if (book.created !== null && book.created !== statement.created) ports.log('[sharedProviders] bill: the sharer states another one')
      if (next.dispute) ports.log(`[sharedProviders] bill: not accepted: ${JSON.stringify(next.dispute)}`)
      for (const refusal of refusals) ports.log(`[sharedProviders] bill: not accepted, and signed for as refused: ${refusal}`)
      for (const { id: request } of book.asked) if (!next.asked.some(asked => asked.id === request)) calls.delete(request)
      if (next !== book) ports.save(id, next)
      for (const [line, slip] of made) {
        if (!book.asked.some(asked => asked.id === line.id)) {
          const kept = unknown.get(id) ?? 0
          if (kept >= UNKNOWN_KEPT) continue
          unknown.set(id, kept + 1)
        }
        ports.history?.add(statement.created, line, slip)
      }
      return
    }
    ports.log('[sharedProviders] bill: a statement was not taken while requests came and went; the next one has its lines')
  }
  const inTurn = (id: string, work: () => Promise<void>): Promise<void> => {
    const next = (taking.get(id) ?? Promise.resolve())
      .then(work)
      .catch(error => ports.log(`[sharedProviders] a bill could not be checked: ${String(error)}`))
    taking.set(id, next)
    void next.then(() => {
      if (taking.get(id) === next) taking.delete(id)
    })
    return next
  }
  const take = (id: string, raw: unknown): Promise<void> => {
    if (raw === undefined || raw === null || disposed) return Promise.resolve()
    return inTurn(id, async () => {
      const statement = readStatement(raw)
      if (statement) await takeRead(id, statement)
    })
  }

  return {
    begin(providerId, row, request, hash, querySource) {
      const record = ports.record(providerId)
      if (!record || record.bills.dispute) return null
      const id = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)))
      const offered = record.offer?.models.find(model => model.row === row)
      const { maxOutputTokens } = request as { maxOutputTokens?: number }
      const output = Math.min(maxOutputTokens ?? offered?.defaultOutputTokens ?? NO_LIMIT, offered?.maxOutputTokens ?? NO_LIMIT)
      change(providerId, book => withAsked(book, { id, row, input: mostInput(request), output, request: hash, at: ports.now() * 1000, most: record.offer ? lineMaxOf(record.offer) : 0 }))
      const call: Call = {
        kind: kindOf(querySource),
        request: requestNumbers(request),
        same: 0,
        way: 0,
        reply: createReplyCount(),
        isWhole: false,
        isOver: false,
        sentAt: 0,
        firstAt: 0,
        endedAt: 0,
      }
      // The oldest go first.
      if (calls.size >= CALLS_MAX) calls.delete(calls.keys().next().value!)
      calls.set(id, call)

      return {
        id,
        sent(same, way) {
          call.same = same
          call.way = way === 'direct' ? WAY_DIRECT : WAY_RELAY
          call.sentAt = Date.now()
          call.isOver = false
        },
        got(chunks, isWhole) {
          const at = Date.now()
          for (const chunk of chunks) call.reply.add(chunk)
          if (call.firstAt === 0 && call.reply.bytes() > 0) call.firstAt = at
          call.isWhole = isWhole
          call.endedAt = at
        },
        over() {
          call.isOver = true
        },
        refused() {
          calls.delete(id)
          change(providerId, book => withoutAsked(book, id))
        },
      }
    },
    offered(providerId, offer) {
      if (!disposed) change(providerId, book => withMost(book, lineMaxOf(offer)))
    },
    async toSend(id) {
      const slips = (taking.get(id) ?? Promise.resolve()).then(() => {
        const kept = bookOf(id)?.slips ?? []
        return kept.length > 0 ? kept.slice(0, SLIPS_SENT) : undefined
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), SIGN_WAIT_MS)
      })
      return Promise.race([slips, late]).finally(() => clearTimeout(timer))
    },
    take,
    isDisputed: id => !!bookOf(id)?.dispute,
    accept(id) {
      const book = bookOf(id)
      if (!book?.dispute || book.created === null) return
      const { created, dispute: { line } } = book
      change(id, acceptDisputed)
      // Its slip is made now, and goes with the next request.
      void inTurn(id, () => takeRead(id, { created, signed: null, lines: [line] }))
    },
    dispose() {
      disposed = true
    },
  }
}
