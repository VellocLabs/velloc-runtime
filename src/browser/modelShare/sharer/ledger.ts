/**
 * Contract: what the sharer keeps of one person's running bill (F-47), as pure
 * functions: the total that person signed last and the replies since. A
 * request is served while what is not signed yet is within a small part of the
 * person's daily allowance; nothing that is still to come is counted in it.
 *
 * Security: `takeSigned` is given bills whose signature was checked. One that
 * names other figures than this side's is not taken: it counts as not signed.
 */
import {
  BILL_LINES_MAX,
  NO_TOTAL,
  addLine,
  isCreated,
  partsMicros,
  readAll,
  readLine,
  readSignedBill,
  type BillLine,
  type BillPart,
  type BillStatement,
  type SignedBill,
} from '../bill/bill'
import { unsignedMax } from '../bill/price'
import type { ShareCredential, ShareState } from './shareState'

export type ShareLedger = {
  /** Unix milliseconds; names the bill. */
  created: number
  signed: SignedBill | null
  /** Numbered on from `signed`. */
  lines: readonly BillLine[]
  /** The person's computer did not accept the first of `lines`. */
  refused: boolean
}

/** Replies that may be unsigned: many small ones would grow every statement. */
export const UNSIGNED_LINES = 100

/** `ledger` with one more reply, in the bill created `now` when there is none. A reply that used nothing gets no line. */
export function billed(ledger: ShareLedger | null, now: number, reply: { id: string; row: string; parts: readonly BillPart[] }): ShareLedger | null {
  const parts = reply.parts.filter(({ tokens }) => Object.values(tokens).some(count => count > 0))
  if (parts.length === 0) return ledger
  const { created, signed, lines, refused } = ledger ?? { created: now, signed: null, lines: [], refused: false }
  const seq = (signed?.seq ?? 0) + lines.length + 1
  return { created, signed, refused, lines: [...lines, { seq, id: reply.id, row: reply.row, parts, micros: partsMicros(parts) }] }
}

export const unsignedMicros = (ledger: ShareLedger | null): number =>
  ledger?.lines.reduce((sum, { micros }) => sum + micros, 0) ?? 0

/** Whether the person has to sign before anything else is served. */
export const isSignatureDue = (ledger: ShareLedger | null, dailyAllowance: number): boolean =>
  ledger !== null &&
  (ledger.lines.length >= UNSIGNED_LINES || unsignedMicros(ledger) > unsignedMax(dailyAllowance))

export const statementOf = (ledger: ShareLedger | null): BillStatement | null =>
  ledger && { created: ledger.created, signed: ledger.signed, lines: ledger.lines }

/**
 * Null: the person signed a bill that this side has no record of. The two are
 * not to begin another one, so nothing is served then.
 */
export function takeSigned(ledger: ShareLedger | null, bill: SignedBill): ShareLedger | null {
  if (!ledger) return null
  const from = ledger.signed?.seq ?? 0
  if (bill.created !== ledger.created || bill.seq <= from) return ledger
  const covered = ledger.lines.slice(0, bill.seq - from)
  const open = covered.reduce(addLine, ledger.signed ?? NO_TOTAL)
  const isTaken = open.seq === bill.seq
    ? open.micros === bill.micros
    // This side's record is an older one: the total that was signed holds.
    // Security: only when it is worth all that is open here, or a made-up number would wipe that out.
    : bill.micros >= open.micros
  return isTaken ? { created: ledger.created, signed: bill, lines: ledger.lines.slice(covered.length), refused: false } : ledger
}

/** The ledger in `raw`; null when it cannot be read. */
export function readLedger(raw: unknown): ShareLedger | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { created, signed: rawSigned, lines: rawLines, refused } = raw as Record<string, unknown>
  const signed = rawSigned === null ? null : readSignedBill(rawSigned)
  const lines = readAll(rawLines, BILL_LINES_MAX, readLine)
  if (!isCreated(created) || !lines || (rawSigned !== null && signed?.created !== created)) return null
  if (lines.some((line, at) => line.seq !== (signed?.seq ?? 0) + at + 1)) return null
  return { created, signed, lines, refused: refused === true }
}

export function changeLedger(state: ShareState, credentialId: string, step: (ledger: ShareLedger | null) => ShareLedger | null): ShareState {
  const before = state.credentials.find(credential => credential.id === credentialId)
  if (!before) return state
  const ledger = step(before.ledger)
  return ledger === before.ledger ? state : withPatch(state, before, { ledger })
}

/** Takes a bill whose signature was checked. */
export function takeBill(state: ShareState, credentialId: string, bill: SignedBill): ShareState {
  const before = state.credentials.find(credential => credential.id === credentialId)
  if (!before) return state
  const ledger = takeSigned(before.ledger, bill)
  if (!ledger) return before.billLost ? state : withPatch(state, before, { billLost: true })
  return ledger === before.ledger ? state : withPatch(state, before, { ledger })
}

const withPatch = (state: ShareState, before: ShareCredential, patch: Partial<ShareCredential>): ShareState =>
  ({ ...state, credentials: state.credentials.map(credential => (credential === before ? { ...credential, ...patch } : credential)) })
