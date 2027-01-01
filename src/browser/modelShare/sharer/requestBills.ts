/**
 * Contract: the bills of the people who use this sharer's models (F-47), as
 * `shareRequests` needs them: what to state, whether a line has to get its
 * slip before anything is served, and taking the slips a person sends. Every
 * line is kept with its slip (`history`), with a note of what this side worked
 * out differently from the person's trace. While bills stop nothing, what
 * would have stopped a request is only logged, and so is a line a person does
 * not accept.
 *
 * Security: a slip whose signature does not check out is dropped with those
 * that came after it, and its line stays without one. Only a slip that could
 * be taken has its signature checked, so sending many costs this side nothing.
 */
import { BILLS_ENFORCED, REFUSED, isSignedBy, type BillStatement, type Slip } from '../bill/bill'
import type { ShareHistory, SlipNote } from '../bill/history'
import { lineHash } from '../bill/lines'
import { placesThatDiffer } from '../bill/trace'
import { firstOpen, isSignatureDue, statementOf, takeSlipOf } from './ledger'
import { signingBase } from '../bill/price'
import { hadOn } from '../space/ofShare'
import type { ShareRequestPorts } from './shareRequests'
import type { ShareState } from './shareState'

/** What this side counted of a request and its reply, as a trace has them. */
export type OwnCount = { request: readonly number[]; reply: readonly number[] }

export type RequestBills = {
  readonly enforced: boolean
  of(credentialId: string): BillStatement | null
  /** The bill whose lines have to get their slips before anything is served; null when nothing is due. */
  due(credentialId: string): BillStatement | null
  /** One whose check fails counts for nothing. */
  take(credentialId: string, slips: readonly Slip[]): Promise<void>
}

/** `counted`: what this side counted of the request with this id, once; undefined when it knows no more. */
export function createRequestBills(
  ports: Pick<ShareRequestPorts, 'state' | 'credential' | 'apply' | 'keep' | 'fingerprint' | 'log' | 'enforceBills' | 'now'> & { history?: ShareHistory },
  counted: (requestId: string) => OwnCount | undefined = () => undefined,
): RequestBills {
  const enforced = ports.enforceBills ?? BILLS_ENFORCED
  const of = (credentialId: string): BillStatement | null => statementOf(ports.credential(credentialId)?.ledger ?? null)
  const saved = (work: Promise<void>): void =>
    void work.catch(error => ports.log(`[modelShare] saving a bill failed: ${String(error)}`))

  const noteOf = (requestId: string, slip: Slip): SlipNote => {
    const own = counted(requestId)
    const differs = own && placesThatDiffer(slip.trace, own.request, own.reply)
    if (!differs) return { unchecked: true }
    return differs.length > 0 ? { differs } : null
  }

  /** False when none of the slips after it is to be looked at. */
  const check = async (credentialId: string, slip: Slip): Promise<boolean> => {
    const credential = ports.credential(credentialId)
    if (!credential) return false
    const { deviceKey: consumer, ledger: before } = credential
    if (!before && !enforced) {
      ports.log('[modelShare] bill: signed for, and not known here')
      return false
    }
    if (before) {
      const from = before.signed?.seq ?? 0
      const isOpen = slip.seq === from + 1 || slip.seq > from + before.lines.length
      if (slip.created !== before.created || slip.seq <= from || !isOpen) return true
    }
    const space = ports.credential(credentialId)?.share
    if (!consumer || !space || !(await isSignedBy({ consumer, sharer: ports.fingerprint, place: credentialId, space }, slip))) return false
    const line = firstOpen(ports.credential(credentialId)?.ledger ?? null)
    const hash = line && line.seq === slip.seq ? await lineHash(line) : null
    // Another computer may have taken the place while that was checked.
    if (ports.credential(credentialId)?.deviceKey !== consumer) return false
    const { ledger } = ports.credential(credentialId)!
    if (!ledger) ports.log('[modelShare] bill: signed for, and not known here')
    if (!ledger && !enforced) return false
    const step = (state: ShareState): ShareState => takeSlipOf(state, credentialId, slip, hash, enforced)
    // That it is lost is shown in the list.
    saved(ledger ? ports.keep(step) : ports.apply(step))
    const now = ports.credential(credentialId)?.ledger ?? null
    if (ledger && now?.signed === slip && line) {
      ports.history?.add(ledger.created, line, slip, noteOf(line.id, slip))
      if (slip.state === REFUSED) ports.log(`[modelShare] bill: reply ${slip.seq} is not accepted (${slip.reason}), ${line.micros} millionths of a dollar`)
    } else if (ledger && !now) ports.log(`[modelShare] bill: reply ${slip.seq} is signed for and not here; the next reply begins a new bill`)
    else if (ledger && line?.seq === slip.seq && slip.created === ledger.created) ports.log(`[modelShare] bill: what was signed for reply ${slip.seq} is not what is here`)
    return true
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
    async take(credentialId, slips) {
      // In the order of their lines: each is taken for the first line that has none.
      for (const slip of [...slips].sort((a, b) => a.seq - b.seq)) {
        const goesOn = await check(credentialId, slip).catch(error => {
          ports.log(`[modelShare] bill: could not be checked: ${String(error)}`)
          return false
        })
        if (!goesOn) return
      }
    },
  }
}
