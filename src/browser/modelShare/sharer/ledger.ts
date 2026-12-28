/**
 * Contract: what the sharer keeps of one person's running bill (F-47), as pure
 * functions: the last totals that person signed and the replies since. A
 * request is served while what is not signed yet is within a small part of the
 * person's daily allowance; nothing that is still to come is counted in it.
 *
 * Security: `takeSigned` is given bills whose signature was checked. One that
 * names other figures than this side's is not taken: it counts as not signed.
 */
import {
  BILL_LINES_MAX,
  NO_TOTALS,
  addLine,
  isBillId,
  partsMicros,
  readAll,
  readLine,
  readSignedBill,
  sameTotals,
  type BillLine,
  type BillPart,
  type BillStatement,
  type SignedBill,
} from '../bill/bill'
import { unsignedMax } from '../bill/price'
import type { ShareState } from './shareState'

export type ShareLedger = {
  id: string
  signed: SignedBill | null
  /** Numbered on from `signed`. */
  lines: readonly BillLine[]
  /** The person's computer did not accept the first of `lines`. */
  refused: boolean
}

/** Replies that may be unsigned: many small ones would grow every statement. */
export const UNSIGNED_LINES = 100

/** `ledger` with one more reply, in a new one under `newId` when there is none. A reply that used nothing gets no line. */
export function billed(ledger: ShareLedger | null, newId: string, reply: { id: string; row: string; parts: readonly BillPart[] }): ShareLedger | null {
  const parts = reply.parts.filter(({ tokens }) => Object.values(tokens).some(count => count > 0))
  if (parts.length === 0) return ledger
  const { id, signed, lines, refused } = ledger ?? { id: newId, signed: null, lines: [], refused: false }
  const seq = (signed?.seq ?? 0) + lines.length + 1
  return { id, signed, refused, lines: [...lines, { seq, id: reply.id, row: reply.row, parts, micros: partsMicros(parts) }] }
}

export const unsignedMicros = (ledger: ShareLedger | null): number =>
  ledger?.lines.reduce((sum, { micros }) => sum + micros, 0) ?? 0

/** Whether the person has to sign before anything else is served. */
export const isSignatureDue = (ledger: ShareLedger | null, dailyAllowance: number): boolean =>
  ledger !== null &&
  (ledger.lines.length >= UNSIGNED_LINES || unsignedMicros(ledger) > unsignedMax(dailyAllowance))

export const statementOf = (ledger: ShareLedger | null): BillStatement | null =>
  ledger && { ledger: ledger.id, signed: ledger.signed, lines: ledger.lines }

/**
 * Null: a new ledger has to begin. That is so when this side's record is lost or older than what was signed: `bill`
 * may not be the last one signed under its id either, and going on from it could give one number to two totals.
 */
export function takeSigned(ledger: ShareLedger | null, bill: SignedBill): ShareLedger | null {
  if (!ledger) return null
  const from = ledger.signed?.seq ?? 0
  if (bill.ledger !== ledger.id || bill.seq <= from) return ledger
  const covered = ledger.lines.slice(0, bill.seq - from)
  const rest = ledger.lines.slice(covered.length)
  if (covered.length === bill.seq - from) {
    return sameTotals(covered.reduce(addLine, ledger.signed ?? NO_TOTALS), bill) ? { id: ledger.id, signed: bill, lines: rest, refused: false } : ledger
  }
  // An older record was put back: the person has signed for more than it knows.
  // Security: ends this record only when it is worth all that is open here, or a made-up number would wipe that out.
  return bill.micros < (ledger.signed?.micros ?? 0) + unsignedMicros(ledger) ? ledger : null
}

/** The ledger in `raw`; null when there is none that can be read, and a new one is begun. */
export function readLedger(raw: unknown): ShareLedger | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { id, signed: rawSigned, lines: rawLines, refused } = raw as Record<string, unknown>
  const signed = rawSigned === null ? null : readSignedBill(rawSigned)
  const lines = readAll(rawLines, BILL_LINES_MAX, readLine)
  if (!isBillId(id) || !lines || (rawSigned !== null && signed?.ledger !== id)) return null
  if (lines.some((line, at) => line.seq !== (signed?.seq ?? 0) + at + 1)) return null
  return { id, signed, lines, refused: refused === true }
}

export function changeLedger(state: ShareState, credentialId: string, step: (ledger: ShareLedger | null) => ShareLedger | null): ShareState {
  const before = state.credentials.find(credential => credential.id === credentialId)
  if (!before) return state
  const ledger = step(before.ledger)
  if (ledger === before.ledger) return state
  return { ...state, credentials: state.credentials.map(credential => (credential === before ? { ...credential, ledger } : credential)) }
}
