/**
 * Contract: what the sharer keeps of one person's running bill (F-47), as pure
 * functions: the last slip that person signed and the replies since, which
 * have none yet. A request is served while what has no slip yet is within a
 * small part of the person's daily allowance; nothing that is still to come is
 * counted in it.
 *
 * Security: `takeSlip` is given slips whose signature was checked. A slip is
 * taken for the first line that has none, and only when it names that line by
 * its hash: one for another line, or for other figures than this side stated,
 * counts as not signed. Whether the person accepts a line is theirs to say.
 */
import {
  BILL_LINES_MAX,
  isCreated,
  partsMicros,
  readAll,
  readLine,
  readSlip,
  type BillLine,
  type BillPart,
  type BillStatement,
  type Slip,
} from '../bill/bill'
import { unsignedMax } from '../bill/price'
import type { ShareCredential, ShareState } from './shareState'

export type ShareLedger = {
  /** Unix milliseconds; names the bill. */
  created: number
  /** The slip for the last line that has one. */
  signed: Slip | null
  /** Numbered on from `signed`. */
  lines: readonly BillLine[]
}

/** Replies that may be without a slip: many small ones would grow every statement. */
export const UNSIGNED_LINES = 100

/** A reply as it is put on the bill. */
export type BilledReply = Pick<BillLine, 'id' | 'row' | 'started' | 'ended' | 'request' | 'reply'> & { parts: readonly BillPart[] }

/** `ledger` with one more reply, in the bill created `now` when there is none. A reply that used nothing gets no line. */
export function billed(ledger: ShareLedger | null, now: number, reply: BilledReply): ShareLedger | null {
  const parts = reply.parts.filter(({ tokens }) => Object.values(tokens).some(count => count > 0))
  if (parts.length === 0) return ledger
  const { created, signed, lines } = ledger ?? { created: now, signed: null, lines: [] }
  const seq = (signed?.seq ?? 0) + lines.length + 1
  return { created, signed, lines: [...lines, { ...reply, seq, parts, micros: partsMicros(parts) }] }
}

export const unsignedMicros = (ledger: ShareLedger | null): number =>
  ledger?.lines.reduce((sum, { micros }) => sum + micros, 0) ?? 0

/** Whether the person has to sign before anything else is served. `had`: what they have for the period, in hundredths of a US cent. */
export const isSignatureDue = (ledger: ShareLedger | null, had: number): boolean =>
  ledger !== null &&
  (ledger.lines.length >= UNSIGNED_LINES || unsignedMicros(ledger) > unsignedMax(had))

export const statementOf = (ledger: ShareLedger | null): BillStatement | null =>
  ledger && { created: ledger.created, signed: ledger.signed, lines: ledger.lines }

/** The first line that has no slip yet; null when every line has one. */
export const firstOpen = (ledger: ShareLedger | null): BillLine | null => ledger?.lines[0] ?? null

/**
 * `hash`: that of the line `firstOpen` gave. Null: the person signed for a
 * bill that this side has no record of. `behind`: they signed for a line
 * further on than any this side has, so its record is an older one.
 */
export function takeSlip(ledger: ShareLedger | null, slip: Slip, hash: string | null): ShareLedger | null | 'behind' {
  if (!ledger) return null
  const from = ledger.signed?.seq ?? 0
  if (slip.created !== ledger.created || slip.seq <= from) return ledger
  if (slip.seq > from + ledger.lines.length) return 'behind'
  // One for a line further on comes again once those before it have theirs.
  if (slip.seq !== from + 1 || hash === null || slip.line !== hash) return ledger
  return { created: ledger.created, signed: slip, lines: ledger.lines.slice(1) }
}

/** The ledger in `raw`; null when it cannot be read. The last slip is kept without lines that cannot. */
export function readLedger(raw: unknown): ShareLedger | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { created, signed: rawSigned, lines: rawLines } = raw as Record<string, unknown>
  const signed = rawSigned === null ? null : readSlip(rawSigned)
  if (!isCreated(created) || (rawSigned !== null && signed?.created !== created)) return null
  const lines = readAll(rawLines, BILL_LINES_MAX, readLine)
  if (lines?.every((line, at) => line.seq === (signed?.seq ?? 0) + at + 1)) return { created, signed, lines }
  return signed && { created, signed, lines: [] }
}

export function changeLedger(state: ShareState, credentialId: string, step: (ledger: ShareLedger | null) => ShareLedger | null): ShareState {
  const before = state.credentials.find(credential => credential.id === credentialId)
  if (!before) return state
  const ledger = step(before.ledger)
  return ledger === before.ledger ? state : withPatch(state, before, { ledger })
}

/**
 * Takes a slip whose signature was checked; `hash` as for `takeSlip`. `isEnforced`: whether a bill that is not here
 * stops the person's requests; otherwise an older record makes way for a new bill.
 */
export function takeSlipOf(state: ShareState, credentialId: string, slip: Slip, hash: string | null, isEnforced: boolean): ShareState {
  const before = state.credentials.find(credential => credential.id === credentialId)
  if (!before) return state
  const ledger = takeSlip(before.ledger, slip, hash)
  if (ledger === 'behind' && !isEnforced) return withPatch(state, before, { ledger: null })
  if (!ledger || ledger === 'behind') return before.billLost ? state : withPatch(state, before, { billLost: true })
  return ledger === before.ledger ? state : withPatch(state, before, { ledger })
}

/** A bill that ended with lines that have no slip, and the computer it was with. */
export type BillGone = { credentialId: string; consumer: string | null; ledger: ShareLedger }

/** The bills of people in both states that `after` has no more, or has another in the place of, while lines of theirs had no slip. */
export function billsGone(before: ShareState, after: ShareState): BillGone[] {
  const gone: BillGone[] = []
  for (const { id, deviceKey, ledger } of before.credentials) {
    if (!ledger || ledger.lines.length === 0) continue
    const now = after.credentials.find(credential => credential.id === id)
    if (now && now.ledger?.created !== ledger.created) gone.push({ credentialId: id, consumer: deviceKey, ledger })
  }
  return gone
}

const withPatch = (state: ShareState, before: ShareCredential, patch: Partial<ShareCredential>): ShareState =>
  ({ ...state, credentials: state.credentials.map(credential => (credential === before ? { ...credential, ...patch } : credential)) })
