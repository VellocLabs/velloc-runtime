/**
 * Contract: the bills of the people who use this sharer's models (F-47), as
 * `shareRequests` needs them: what to state, whether a line has to get its
 * slip before anything is served, and taking the slips a person sends. Every
 * line is kept with its slip (`history`), with a note of what this side worked
 * out differently from the person's trace, and is on disk there before the
 * bill goes on to the next line: the bill keeps only the last slip, and a slip
 * is taken once. One that could not be written is taken when it comes again.
 * The slips of a message are written together.
 * A line whose bill makes way for another before it had a slip is kept there
 * too, as unsigned; one whose slip came and is not written or not looked at yet
 * is kept with it. While bills stop nothing, what would have stopped a request
 * is only logged, and so is a line a person does not accept.
 *
 * Security: a slip whose signature does not check out is dropped with those
 * that came after it, and its line stays without one. Only a slip that could
 * be taken has its signature checked, so sending many costs this side nothing.
 */
import { BILLS_ENFORCED, REFUSED, isSignedBy, type BillLine, type BillParties, type BillStatement, type Slip } from '../bill/bill'
import type { ShareHistory, SignedRow, SlipNote } from '../bill/history'
import { lineHash } from '../bill/lines'
import { placesThatDiffer } from '../bill/trace'
import { changeLedger, firstOpen, isSignatureDue, statementOf, takeSlip, takeSlipOf, type ShareLedger } from './ledger'
import { signingBase } from '../bill/price'
import { hadOn } from '../space/ofShare'
import { withSpeeds } from './speeds'
import type { ShareRequestPorts } from './shareRequests'
import type { ShareState } from './shareState'

/** What this side counted of a request and its reply, as a trace has them. */
export type OwnCount = { request: readonly number[]; reply: readonly number[]; way: number }
/** What was counted of the requests that have a line and no slip yet, by `countKey`. */
export type OwnCounts = Pick<Map<string, OwnCount>, 'get' | 'delete'>
/** Security: with the place, since a request's id is the consumer's own and two people can use the same. */
export const countKey = (credentialId: string, requestId: string): string => `${credentialId} ${requestId}`

export type RequestBills = {
  readonly enforced: boolean
  of(credentialId: string): BillStatement | null
  /** The bill whose lines have to get their slips before anything is served; null when nothing is due. */
  due(credentialId: string): BillStatement | null
  /**
   * Resolves once they are taken, which can be as long as the disk needs. One whose check fails counts for nothing.
   * Those of one person that come while others are looked at are taken together after them.
   */
  take(credentialId: string, slips: readonly Slip[]): Promise<void>
  /** The bill `ledger` of the computer with the key `consumer` made way for another: its lines that have no slip are kept as such. */
  gaveUp(credentialId: string, consumer: string | null, ledger: ShareLedger): void
  /** Resolves once no slip is looked at or written, which can be as long as the disk needs. */
  settled(): Promise<void>
}

/** Slips of one person that wait while the disk is slow. Those beyond come again. */
const WAITING_MAX = 200

/** A slip whose signature was checked, for `line`, whose hash is `hash`. */
type Ready = { line: BillLine; slip: Slip; hash: string }

/** A checked slip that is not on disk, as its row. `isWriting`: it is on its way there. */
type Unwritten = { row: SignedRow; isWriting: boolean }

/** `ledger` once each of `ready` is taken that is for its next line. */
const ledgerWith = (ledger: ShareLedger | null, ready: readonly Ready[]): ShareLedger | null =>
  ready.reduce((now, { slip, hash }) => {
    const taken = takeSlip(now, slip, hash)
    return taken === null || taken === 'behind' ? now : taken
  }, ledger)

/** `counts`: what this side counted of each request; one is forgotten once its line has its slip. */
export function createRequestBills(
  ports: Pick<ShareRequestPorts, 'state' | 'credential' | 'apply' | 'keep' | 'fingerprint' | 'log' | 'enforceBills' | 'now'> & { history?: ShareHistory },
  counts: OwnCounts = new Map(),
): RequestBills {
  const enforced = ports.enforceBills ?? BILLS_ENFORCED
  const of = (credentialId: string): BillStatement | null => statementOf(ports.credential(credentialId)?.ledger ?? null)
  const saved = (work: Promise<void>): void =>
    void work.catch(error => ports.log(`[modelShare] saving a bill failed: ${String(error)}`))
  /** By person: the slips that are looked at now. */
  const taking = new Map<string, Promise<void>>()
  /** By person: those that came meanwhile, by bill and number, which are looked at together afterwards. */
  const waiting = new Map<string, { slips: Map<string, Slip>; turn: Promise<void> }>()

  /** By person: those that are looked at now. */
  const looking = new Map<string, readonly Slip[]>()
  /** By person: what is not on disk of the checked slips, by number. All are of one bill. */
  const unwritten = new Map<string, Map<number, Unwritten>>()
  const ledgerOf = (credentialId: string): ShareLedger | null => ports.credential(credentialId)?.ledger ?? null

  /** Those of a bill that is not the person's any more are left to the history, which writes them when the disk takes them. */
  const leaveToHistory = (credentialId: string): void => {
    const rows = unwritten.get(credentialId)
    const created = ledgerOf(credentialId)?.created
    for (const [seq, { row: { line, slip, note }, isWriting }] of rows ?? []) {
      if (isWriting || slip.created === created) continue
      ports.history?.add(slip.created, line, slip, note)
      rows!.delete(seq)
    }
    if (rows?.size === 0) unwritten.delete(credentialId)
  }

  const noteOf = (credentialId: string, requestId: string, slip: Slip): SlipNote => {
    const own = counts.get(countKey(credentialId, requestId))
    const differs = own && placesThatDiffer(slip.trace, own.request, own.reply, own.way)
    if (!differs) return { unchecked: true }
    return differs.length > 0 ? { differs } : null
  }

  /** Lines of a bill that made way, with the slips that came for them and were not looked at: one that does not check out leaves its line unsigned. */
  const keepLate = async (history: ShareHistory, parties: BillParties, created: number, rows: readonly SignedRow[]): Promise<void> => {
    for (const { line, slip, note } of rows) {
      if (slip.line === (await lineHash(line)) && (await isSignedBy(parties, slip))) history.add(created, line, slip, note)
      else history.addUnsigned(created, parties, line)
    }
  }

  /** Those under way. */
  const keeping = new Set<Promise<void>>()

  const gaveUp = (credentialId: string, consumer: string | null, ledger: ShareLedger): void => {
    const space = ports.credential(credentialId)?.share
    if (!consumer || !space || !ports.history) return
    const parties = { consumer, sharer: ports.fingerprint, place: credentialId, space }
    const signed = unwritten.get(credentialId)
    const came = new Map<number, Slip>()
    for (const slip of [...(looking.get(credentialId) ?? []), ...(waiting.get(credentialId)?.slips.values() ?? [])]) {
      if (slip.created === ledger.created) came.set(slip.seq, slip)
    }
    const late: SignedRow[] = []
    for (const line of ledger.lines) {
      const slip = came.get(line.seq)
      if (signed?.get(line.seq)?.row.slip.created !== ledger.created) {
        if (slip) late.push({ line, slip, note: noteOf(credentialId, line.id, slip) })
        else ports.history.addUnsigned(ledger.created, parties, line)
      }
      counts.delete(countKey(credentialId, line.id))
    }
    leaveToHistory(credentialId)
    if (late.length === 0) return
    const kept = keepLate(ports.history, parties, ledger.created, late)
      .catch(error => ports.log(`[modelShare] bill: lines that made way could not be kept: ${String(error)}`))
      .finally(() => keeping.delete(kept))
    keeping.add(kept)
  }

  const consumerOf = (credentialId: string): string | null => ports.credential(credentialId)?.deviceKey ?? null

  /** Writes the lines of `ready` with their slips, and takes those that are on disk. False when one is not. */
  const keepAndTake = async (credentialId: string, consumer: string, ready: readonly Ready[]): Promise<boolean> => {
    if (ready.length === 0) return true
    // Their bill made way while they were checked, and `gaveUp` keeps them.
    if (ledgerOf(credentialId)?.created !== ready[0]!.slip.created) return consumerOf(credentialId) === consumer
    const rows = ready.map(({ line, slip }): SignedRow => ({ line, slip, note: noteOf(credentialId, line.id, slip) }))
    const held = unwritten.get(credentialId) ?? new Map<number, Unwritten>()
    unwritten.set(credentialId, held)
    for (const row of rows) held.set(row.line.seq, { row, isWriting: true })
    const written = ports.history ? await ports.history.put(ready[0]!.slip.created, rows) : rows.length
    for (const [at, row] of rows.entries()) {
      if (at < written) held.delete(row.line.seq)
      else held.set(row.line.seq, { row, isWriting: false })
    }
    leaveToHistory(credentialId)
    if (written < rows.length) ports.log(`[modelShare] bill: ${rows.length - written} slips from reply ${ready[written]!.slip.seq} on could not be kept, and are taken when they come again`)
    // Another computer may have taken the place while that was written.
    if (consumerOf(credentialId) !== consumer) return false
    const kept = ready.slice(0, written)
    saved(ports.keep(state => withSpeeds(state, changeLedger(state, credentialId, ledger => ledgerWith(ledger, kept)), credentialId, kept)))
    // A bill that made way for another meanwhile took none of them.
    const signed = ledgerOf(credentialId)?.signed
    for (const { line, slip } of kept) {
      if (signed?.created !== slip.created || signed.seq < slip.seq) break
      counts.delete(countKey(credentialId, line.id))
      if (slip.state === REFUSED) ports.log(`[modelShare] bill: reply ${slip.seq} is not accepted (${slip.reason}), ${line.micros} millionths of a dollar`)
    }
    return written === rows.length
  }

  /** What a slip does that is for no line that can take it. False when none of those after it is to be looked at. */
  const settleOther = (credentialId: string, consumer: string, slip: Slip, line: BillLine | null, hash: string | null): boolean => {
    const before = ledgerOf(credentialId)
    if (!before) ports.log('[modelShare] bill: signed for, and not known here')
    if (!before && !enforced) return false
    const taken = before && takeSlip(before, slip, hash)
    // The bill changed meanwhile, and this one could be taken by now: it comes again.
    if (taken && taken !== 'behind' && taken !== before) return false
    const step = (state: ShareState): ShareState => takeSlipOf(state, credentialId, slip, hash, enforced)
    // That it is lost is shown in the list.
    saved(before ? ports.keep(step) : ports.apply(step))
    if (before && !ledgerOf(credentialId)) {
      ports.log(`[modelShare] bill: reply ${slip.seq} is signed for and not here; the next reply begins a new bill`)
      gaveUp(credentialId, consumer, before)
    } else if (before && line?.seq === slip.seq && slip.created === before.created) ports.log(`[modelShare] bill: what was signed for reply ${slip.seq} is not what is here`)
    return true
  }

  const takeAll = async (credentialId: string, slips: readonly Slip[]): Promise<void> => {
    const consumer = consumerOf(credentialId)
    if (!consumer) return
    leaveToHistory(credentialId)
    /** Those that were checked and are for the next lines without one, in their order. */
    let ready: Ready[] = []
    const ledgerNow = (): ShareLedger | null => ledgerWith(ledgerOf(credentialId), ready)
    // In the order of their lines: each is taken for the first line that has none.
    for (const slip of [...slips].sort((a, b) => a.seq - b.seq)) {
      const before = ledgerNow()
      if (!before && !enforced) {
        ports.log('[modelShare] bill: signed for, and not known here')
        break
      }
      if (before) {
        const from = before.signed?.seq ?? 0
        const isOpen = slip.seq === from + 1 || slip.seq > from + before.lines.length
        if (slip.created !== before.created || slip.seq <= from || !isOpen) continue
      }
      const space = ports.credential(credentialId)?.share
      if (!space || !(await isSignedBy({ consumer, sharer: ports.fingerprint, place: credentialId, space }, slip))) break
      const line = firstOpen(ledgerNow())
      const hash = line && line.seq === slip.seq ? await lineHash(line) : null
      // Another computer may have taken the place while that was checked.
      if (consumerOf(credentialId) !== consumer) return
      const now = ledgerNow()
      const taken = now && takeSlip(now, slip, hash)
      if (line && hash && taken && taken !== 'behind' && taken !== now) {
        ready.push({ line, slip, hash })
        continue
      }
      // First those before it, which the bill may not have any more after it.
      if (!(await keepAndTake(credentialId, consumer, ready))) return
      ready = []
      if (!settleOther(credentialId, consumer, slip, line, hash)) return
    }
    await keepAndTake(credentialId, consumer, ready)
  }

  return {
    enforced,
    of,
    due(credentialId) {
      const credential = ports.credential(credentialId)
      if (!credential) return null
      const had = hadOn(ports.state(), credential, ports.now())
      if (!isSignatureDue(credential.ledger, signingBase(credential.budget === null ? 'day' : 'none', had))) return null
      if (enforced) return of(credentialId)
      ports.log(`[modelShare] bill: ${credential.ledger!.lines.length} replies are not signed for; a request would wait here`)
      return null
    },
    take(credentialId, slips) {
      const next = waiting.get(credentialId)
      const held = next?.slips ?? new Map<string, Slip>()
      for (const slip of slips) {
        const key = `${slip.created} ${slip.seq}`
        if (held.size < WAITING_MAX || held.has(key)) held.set(key, slip)
      }
      if (next) return next.turn
      // One at a time: a slip that came twice is written once.
      const turn = (taking.get(credentialId) ?? Promise.resolve()).then(async () => {
        waiting.delete(credentialId)
        const slips = [...held.values()]
        looking.set(credentialId, slips)
        await takeAll(credentialId, slips).catch(error => ports.log(`[modelShare] bill: could not be checked: ${String(error)}`))
        looking.delete(credentialId)
      })
      waiting.set(credentialId, { slips: held, turn })
      taking.set(credentialId, turn)
      void turn.then(() => {
        if (taking.get(credentialId) === turn) taking.delete(credentialId)
      })
      return turn
    },
    gaveUp,
    async settled() {
      while (taking.size + keeping.size > 0) await Promise.all([...taking.values(), ...keeping])
    },
  }
}
