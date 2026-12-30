/**
 * Contract: the bills of the people who use this sharer's models (F-47), as
 * `shareRequests` needs them: what to state, whether one has to be signed
 * before anything is served, and taking a signed one. While bills stop
 * nothing, what would have stopped a request is only logged.
 *
 * Security: a signature that does not check out is dropped, and what it was
 * for stays unsigned.
 */
import { BILLS_ENFORCED, isSignedBy, type BillStatement, type SignedBill } from '../bill/bill'
import { isSignatureDue, statementOf, takeBill as withBill } from './ledger'
import { allowanceOn } from './spending'
import type { ShareRequestPorts } from './shareRequests'
import type { ShareState } from './shareState'

export type RequestBills = {
  readonly enforced: boolean
  of(credentialId: string): BillStatement | null
  /** The bill the person has to sign before anything is served; null when nothing is due. */
  due(credentialId: string): BillStatement | null
  /** One whose check fails counts as not signed. */
  take(credentialId: string, bill: SignedBill): Promise<void>
}

export function createRequestBills(
  ports: Pick<ShareRequestPorts, 'credential' | 'apply' | 'keep' | 'fingerprint' | 'log' | 'enforceBills' | 'now'>,
): RequestBills {
  const enforced = ports.enforceBills ?? BILLS_ENFORCED
  const of = (credentialId: string): BillStatement | null => statementOf(ports.credential(credentialId)?.ledger ?? null)
  const saved = (work: Promise<void>): void =>
    void work.catch(error => ports.log(`[modelShare] saving a bill failed: ${String(error)}`))

  const check = async (credentialId: string, bill: SignedBill): Promise<void> => {
    const consumer = ports.credential(credentialId)?.deviceKey
    if (!consumer || !(await isSignedBy({ consumer, sharer: ports.fingerprint, place: credentialId }, bill, enforced))) return
    // Another computer may have taken the place while that was checked.
    if (ports.credential(credentialId)?.deviceKey !== consumer) return
    const { ledger } = ports.credential(credentialId)!
    if (!ledger) ports.log('[modelShare] bill: signed, and not known here')
    if (!ledger && !enforced) return
    const step = (state: ShareState): ShareState => withBill(state, credentialId, bill)
    // That it is lost is shown in the list.
    saved(ledger ? ports.keep(step) : ports.apply(step))
    const { signed = null } = ports.credential(credentialId)?.ledger ?? {}
    if (ledger && signed !== ledger.signed) ports.log(`[modelShare] bill: signed up to reply ${bill.seq}, ${bill.micros} millionths of a dollar`)
    else if (ledger && bill.seq > (ledger.signed?.seq ?? 0)) ports.log(`[modelShare] bill: the total signed for reply ${bill.seq} is not the one here`)
  }

  return {
    enforced,
    of,
    due(credentialId) {
      const credential = ports.credential(credentialId)
      if (!credential || !isSignatureDue(credential.ledger, allowanceOn(credential, ports.now()))) return null
      if (enforced) return of(credentialId)
      ports.log(`[modelShare] bill: ${credential.ledger!.lines.length} replies are not signed; a request would wait here`)
      return null
    },
    take: (credentialId, bill) =>
      check(credentialId, bill).catch(error => ports.log(`[modelShare] bill: could not be checked: ${String(error)}`)),
  }
}
