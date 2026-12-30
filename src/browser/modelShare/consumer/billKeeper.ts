/**
 * Contract: keeps the bill with each sharer (F-47). A statement comes with the
 * end of a reply, and `sharedSource` sends the signature back at once. Every
 * request carries the latest one too, whichever conversation it is from, so
 * one that was lost on its way is made up for.
 */
import { base64UrlEncode } from '../base64url'
import { BILLS_ENFORCED, isSignedBy, readStatement, signBill, type BillParties, type SignedBill } from '../bill/bill'
import { mostInput } from '../bill/expected'
import { MICROS_PER_UNIT, unsignedMax } from '../bill/price'
import type { ModelShareChunk } from '../wire'
import { acceptDisputed, begunAgain, takeStatement, withAsked, withoutAsked, type AgreedPrice, type BillBook } from './billBook'
import type { DeviceKey } from '../../deviceKey/deviceKey'
import type { SharedProviderRecord } from './sharedProviders'

/** A request goes without its signature rather than wait longer. */
const SIGN_WAIT_MS = 2_000
const NO_LIMIT = 1_000_000_000

export type BillKeeperPorts = {
  record(providerId: string): SharedProviderRecord | undefined
  save(providerId: string, bills: BillBook): void
  /** The key the place of `record` was taken with; null when this computer has it no more. */
  key(record: SharedProviderRecord): Promise<DeviceKey | null>
  /** Unix seconds. */
  now(): number
  log(message: string): void
  /** `BILLS_ENFORCED` unless said otherwise: whether what is not accepted stops the requests. */
  enforce?: boolean
}

/** One request under way. */
export type BilledRequest = {
  /** What the sharer bills it under. */
  id: string
  /** The sharer did not take it. */
  refused(): void
}

export type BillKeeper = {
  /** Null while the sharer's figures are disputed: nothing is sent then. */
  begin(providerId: string, row: string, request: Record<string, unknown>): BilledRequest | null
  /** Once every statement that came is checked: the latest signature, to send along; none when that takes too long. */
  toSend(providerId: string): Promise<SignedBill | undefined>
  /** What the sharer states, as it came. */
  take(providerId: string, statement: unknown): Promise<void>
  isDisputed(providerId: string): boolean
  /** The person takes the sharer's figures. */
  accept(providerId: string): void
  dispose(): void
}

export function createBillKeeper(ports: BillKeeperPorts): BillKeeper {
  const enforce = ports.enforce ?? BILLS_ENFORCED
  /** Statements of one sharer are taken in the order they came. */
  const taking = new Map<string, Promise<void>>()
  let disposed = false

  const bookOf = (id: string): BillBook | undefined => ports.record(id)?.bills
  const change = (id: string, step: (book: BillBook) => BillBook): void => {
    const book = bookOf(id)
    if (!book) return
    const next = step(book)
    if (next !== book) ports.save(id, next)
  }
  /** Null while no place is taken. */
  const partiesOf = ({ deviceKey, sharerFingerprint, credentialId }: SharedProviderRecord): BillParties | null =>
    deviceKey === null || credentialId === null ? null : { consumer: deviceKey, sharer: sharerFingerprint, place: credentialId }

  const sign = async (id: string): Promise<SignedBill | undefined> => {
    const record = ports.record(id)
    if (!record || record.bills.total.seq === 0) return undefined
    const key = await ports.key(record)
    const parties = partiesOf(record)
    const { created, total } = record.bills
    return key && parties && created !== null ? signBill(key, parties, created, total, ports.now(), enforce) : undefined
  }

  const priceOf = ({ prices }: SharedProviderRecord) => (row: string): AgreedPrice => prices[row]

  const takeNow = async (id: string, raw: unknown): Promise<void> => {
    const statement = readStatement(raw)
    const record = ports.record(id)
    if (!statement || !record) return
    const parties = partiesOf(record)
    const isOwn = statement.signed !== null && parties !== null && (await isSignedBy(parties, statement.signed, enforce))
    const now = ports.record(id)
    // Another place meanwhile: this is about the last one.
    if (!now || now.credentialId !== record.credentialId) return
    const dailyAllowance = now.offer?.dailyAllowance
    const lineMax = dailyAllowance === undefined ? Infinity : dailyAllowance * MICROS_PER_UNIT
    const step = (book: BillBook): BillBook => takeStatement(book, statement, isOwn, priceOf(now), unsignedMax(dailyAllowance ?? 0), lineMax)
    change(id, book => {
      if (book.created !== null && book.created !== statement.created) ports.log('[sharedProviders] bill: the sharer states another one')
      let next = step(book)
      // While nothing hangs on it, a sharer who lost the bill and began a new one is followed.
      if (!enforce && book.created !== null && statement.created > book.created) {
        const anew = begunAgain(book)
        const taken = step(anew)
        if (taken !== anew) next = taken
      }
      if (next.dispute) ports.log(`[sharedProviders] bill: not accepted: ${JSON.stringify(next.dispute)}`)
      while (!enforce && next.dispute) next = step(acceptDisputed(next))
      return next
    })
  }
  const take = (id: string, raw: unknown): Promise<void> => {
    if (raw === undefined || raw === null || disposed) return Promise.resolve()
    const next = (taking.get(id) ?? Promise.resolve())
      .then(() => takeNow(id, raw))
      .catch(error => ports.log(`[sharedProviders] a bill could not be checked: ${String(error)}`))
    taking.set(id, next)
    void next.then(() => {
      if (taking.get(id) === next) taking.delete(id)
    })
    return next
  }

  return {
    begin(providerId, row, request) {
      const record = ports.record(providerId)
      if (!record || record.bills.dispute) return null
      const id = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)))
      const offered = record.offer?.models.find(model => model.row === row)
      const { maxOutputTokens } = request as { maxOutputTokens?: number }
      const output = Math.min(maxOutputTokens ?? offered?.defaultOutputTokens ?? NO_LIMIT, offered?.maxOutputTokens ?? NO_LIMIT)
      change(providerId, book => withAsked(book, { id, row, input: mostInput(request), output }))

      return {
        id,
        refused: () => change(providerId, book => withoutAsked(book, id)),
      }
    },
    async toSend(id) {
      const signed = (taking.get(id) ?? Promise.resolve()).then(() => sign(id)).catch(error => {
        ports.log(`[sharedProviders] bill: could not be signed: ${String(error)}`)
        return undefined
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), SIGN_WAIT_MS)
      })
      return Promise.race([signed, late]).finally(() => clearTimeout(timer))
    },
    take,
    isDisputed: id => !!bookOf(id)?.dispute,
    accept: id => change(id, acceptDisputed),
    dispose() {
      disposed = true
    },
  }
}
